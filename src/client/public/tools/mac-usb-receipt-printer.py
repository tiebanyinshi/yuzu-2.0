#!/usr/bin/env python3
"""
柚子 yuzu · Mac 端 TM-T83III PyUSB 自适应切纸直连打印服务（不走 macOS CUPS 打印队列）。

设备规范：
  - 默认按 VID 0x04B8（EPSON）自动枚举 USB bulk OUT 端点，不写死 PID；
    可用 --serial 或 --uri（如 usb://EPSON/TM-T83III-S/C?serial=58355A460116810000）锁定单台设备。
  - 80mm 热敏纸 / 203 dpi，有效打印宽 72mm = 576 点（72 字节/行）。
  - ESC/POS 字节流：1B 40（ESC @）初始化 + 单据内容（576 点宽黑白位图 GS v 0 分带输出，空白行 ESC J 走纸）+ 1D 56 42 00（GS V B 0）自适应半切。
  - 由打印机按实际内容长度自动裁切，彻底取消 macOS CUPS 固定纸张高度与长单分页断开。

运行环境：
  - 目标 Mac 已安装 libusb-package + pyusb，并已删除 CUPS 队列。
  - 中文转 576 点宽黑白位图优先使用 Pillow（若已装），否则自动调用 macOS 系统内置 CoreGraphics + CoreText，无需额外三方依赖。

常用命令：
  python3 mac-usb-receipt-printer.py --list
  python3 mac-usb-receipt-printer.py --test-short
  python3 mac-usb-receipt-printer.py --test-long
  python3 mac-usb-receipt-printer.py --text "汤崎测试小票\\n80mm 自适应切纸"
  python3 mac-usb-receipt-printer.py --port 17891 --allow-origin https://sys.yuzusystem.xyz
  python3 mac-usb-receipt-printer.py --port 17891 --relay-port 9101
  python3 mac-usb-receipt-printer.py --install-launchagent --allow-origin https://sys.yuzusystem.xyz
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import ctypes.util
import http.server
import ipaddress
import json
import os
import plistlib
import re
import socket
import struct
import sys
import threading
import time
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

SERVICE_NAME = "yuzu-mac-usb-receipt"
SERVICE_VERSION = "1.0.0"

DEFAULT_VID = 0x04B8
DEFAULT_HTTP_HOST = "127.0.0.1"
DEFAULT_HTTP_PORT = 17891
RECEIPT_WIDTH_DOTS = 576
RECEIPT_WIDTH_BYTES = RECEIPT_WIDTH_DOTS // 8  # 72 bytes per row
DEFAULT_BAND_MAX_ROWS = 255
DEFAULT_BOTTOM_FEED_DOTS = 16  # 2mm 安全留白，随后执行 GS V B 0 自动走到切刀位并半切
MAX_RASTER_HEIGHT_DOTS = 20_000  # 约 2.5 米超长单据上限，防止异常内存占用
MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024  # 8 MiB
USB_WRITE_CHUNK_BYTES = 4096
USB_WRITE_TIMEOUT_MS = 10_000
RELAY_CONN_TIMEOUT_SEC = 30.0

ESC_INIT = b"\x1b\x40"  # ESC @ 初始化
GS_CUT_PARTIAL = b"\x1d\x56\x42\x00"  # GS V B 0：走纸到切刀位并半切
LAUNCH_AGENT_LABEL = "com.yuzu.mac-usb-receipt-printer"

# ───────────────────────── 工具与协议解析 ─────────────────────────


def parse_vid(raw: str | int) -> int:
    if isinstance(raw, int):
        val = raw
    else:
        s = str(raw).strip().lower()
        val = int(s, 16) if s.startswith("0x") else int(s, 0)
    if not (0 < val <= 0xFFFF):
        raise ValueError(f"无效 VID：{raw}")
    return val


def parse_serial_from_uri(uri_or_serial: str | None) -> str | None:
    if not uri_or_serial:
        return None
    text = uri_or_serial.strip()
    if not text:
        return None
    if "://" in text:
        parsed = urllib.parse.urlparse(text)
        qs = urllib.parse.parse_qs(parsed.query)
        serials = qs.get("serial")
        if serials and serials[0].strip():
            return serials[0].strip()
        return None
    return text


def normalize_origin(raw: str | None) -> str | None:
    if not raw or "\r" in raw or "\n" in raw:
        return None
    s = raw.strip()
    if not s:
        return None
    try:
        u = urllib.parse.urlparse(s)
    except Exception:
        return None
    if u.scheme not in ("http", "https") or not u.hostname:
        return None
    scheme = "https" if u.scheme == "https" else "http"
    raw_host = u.hostname.lower()
    if raw_host != "::1" and not re.fullmatch(r"[a-z0-9.-]{1,253}", raw_host):
        return None
    port = u.port
    if port is not None and not (1 <= port <= 65535):
        return None
    default_port = 443 if scheme == "https" else 80
    host = f"[{raw_host}]" if ":" in raw_host else raw_host
    if port and port != default_port:
        return f"{scheme}://{host}:{port}"
    return f"{scheme}://{host}"


def is_default_allowed_origin(origin: str) -> bool:
    """未显式指定 --allow-origin 时，默认仅放行柚子域名、本机回环与内网/Tailscale 门店地址，拒绝无关公网站点。"""
    norm = normalize_origin(origin)
    if not norm:
        return False
    u = urllib.parse.urlparse(norm)
    host = (u.hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    if host == "yuzusystem.xyz" or host.endswith(".yuzusystem.xyz"):
        return True
    if host.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip in ipaddress.ip_network("100.64.0.0/10")
    except ValueError:
        return False


def is_local_host_header(host: str | None, port: int) -> bool:
    if not host:
        return False
    h = host.strip().lower()
    return h in (f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}")


def origin_allowed(origin: str | None, allow_origins: Sequence[str]) -> str | None:
    if not origin:
        return None
    norm = normalize_origin(origin)
    if not norm:
        return None
    if allow_origins:
        for candidate in allow_origins:
            if candidate == norm:
                return candidate
        return None
    return norm if is_default_allowed_origin(norm) else None


# ───────────────────────── 576 点宽位图与 ESC/POS 编码 ─────────────────────────


def pad_or_validate_mono(
    mono: bytes, width: int, height: int, target_width: int = RECEIPT_WIDTH_DOTS
) -> tuple[bytes, int, int]:
    """核对 1-bit 单色位图尺寸；宽度小于 576 点时水平居中补白到 576 点，确保 80mm 满宽对齐。"""
    if width <= 0 or width % 8 != 0:
        raise ValueError(f"位图宽度必须是 8 的整数倍，当前为 {width}")
    if height <= 0 or height > MAX_RASTER_HEIGHT_DOTS:
        raise ValueError(f"位图高度超出允许范围（1–{MAX_RASTER_HEIGHT_DOTS}），当前为 {height}")
    src_stride = width // 8
    expected = src_stride * height
    if len(mono) != expected:
        raise ValueError(f"位图字节数不符：期望 {expected}，实际 {len(mono)}")
    if width == target_width:
        return mono, width, height
    if width > target_width:
        raise ValueError(f"位图宽度 {width} 超过 80mm 最大可打印宽度 {target_width} 点")
    dst_stride = target_width // 8
    pad_left_bytes = (dst_stride - src_stride) // 2
    out = bytearray(dst_stride * height)
    for row in range(height):
        src_off = row * src_stride
        dst_off = row * dst_stride + pad_left_bytes
        out[dst_off : dst_off + src_stride] = mono[src_off : src_off + src_stride]
    return bytes(out), target_width, height


def encode_raster_escpos(
    mono: bytes,
    width: int = RECEIPT_WIDTH_DOTS,
    height: int = 0,
    *,
    band_max_rows: int = DEFAULT_BAND_MAX_ROWS,
    top_feed_dots: int = 0,
    bottom_feed_dots: int = DEFAULT_BOTTOM_FEED_DOTS,
    cut: bool = True,
    trim_trailing_blank: bool = True,
) -> bytes:
    """
    将 576 点宽 1-bit 黑白位图编码为自适应长度 ESC/POS 字节流：
      1B 40（ESC @） + [ESC J 顶部走纸] + [GS v 0 条带 / ESC J 空白行] + [ESC J 底部安全留白] + 1D 56 42 00（GS V B 0 半切）。
    按 band_max_rows（默认 255 行）分带发送 GS v 0，长单据不分页不断开、不爆打印机缓存。
    """
    if height <= 0:
        if width <= 0 or width % 8 != 0:
            raise ValueError(f"无效宽度：{width}")
        stride = width // 8
        if len(mono) == 0 or len(mono) % stride != 0:
            raise ValueError("位图为空或长度与宽度不匹配")
        height = len(mono) // stride

    mono, width, height = pad_or_validate_mono(mono, width, height, RECEIPT_WIDTH_DOTS)
    if band_max_rows < 1 or band_max_rows > 1024:
        raise ValueError("band_max_rows 应在 1–1024 之间")

    stride = width // 8
    blank_row = b"\x00" * stride

    content_end = height
    if trim_trailing_blank:
        while content_end > 0 and mono[(content_end - 1) * stride : content_end * stride] == blank_row:
            content_end -= 1

    out = bytearray()
    out.extend(ESC_INIT)

    def emit_feed_dots(dots: int) -> None:
        rem = max(0, int(dots))
        while rem > 0:
            step = min(255, rem)
            out.extend((0x1B, 0x4A, step))
            rem -= step

    if top_feed_dots > 0:
        emit_feed_dots(top_feed_dots)

    row = 0
    while row < content_end:
        is_blank = mono[row * stride : (row + 1) * stride] == blank_row
        end = row + 1
        limit = 255 if is_blank else band_max_rows
        while end < content_end and (end - row) < limit:
            next_blank = mono[end * stride : (end + 1) * stride] == blank_row
            if next_blank != is_blank:
                break
            end += 1
        span = end - row
        if is_blank:
            out.extend((0x1B, 0x4A, span))
        else:
            # GS v 0 m xL xH yL yH d1...dk (m=0 正常密度 203x203dpi)
            out.extend(
                (
                    0x1D,
                    0x76,
                    0x30,
                    0x00,
                    stride & 0xFF,
                    (stride >> 8) & 0xFF,
                    span & 0xFF,
                    (span >> 8) & 0xFF,
                )
            )
            out.extend(mono[row * stride : end * stride])
        row = end

    if bottom_feed_dots > 0:
        emit_feed_dots(bottom_feed_dots)

    if cut:
        out.extend(GS_CUT_PARTIAL)

    return bytes(out)


def gray_to_mono(gray: bytes | bytearray, width: int, height: int, threshold: int = 165) -> bytes:
    """8-bit 灰度缓冲（0=黑, 255=白）转为 1-bit MSB 优先单色位图（1=黑点, 0=白）。"""
    if width % 8 != 0:
        raise ValueError(f"宽度必须是 8 的整数倍：{width}")
    if len(gray) != width * height:
        raise ValueError(f"灰度缓冲长度不符：期望 {width * height}，实际 {len(gray)}")
    stride = width // 8
    out = bytearray(stride * height)
    for y in range(height):
        row_g = y * width
        row_o = y * stride
        for bx in range(stride):
            px = row_g + bx * 8
            val = 0
            if gray[px] < threshold:
                val |= 0x80
            if gray[px + 1] < threshold:
                val |= 0x40
            if gray[px + 2] < threshold:
                val |= 0x20
            if gray[px + 3] < threshold:
                val |= 0x10
            if gray[px + 4] < threshold:
                val |= 0x08
            if gray[px + 5] < threshold:
                val |= 0x04
            if gray[px + 6] < threshold:
                val |= 0x02
            if gray[px + 7] < threshold:
                val |= 0x01
            out[row_o + bx] = val
    return bytes(out)


def mono_to_pbm(mono: bytes, width: int, height: int) -> bytes:
    """导出为标准 P4 二进制 PBM 图（可用于离线验收、macOS 预览打开）。"""
    return f"P4\n{width} {height}\n".encode("ascii") + mono


# ───────────────────────── 中文单据 → 576 点宽黑白位图渲染 ─────────────────────────


@dataclass(frozen=True)
class ReceiptBlock:
    kind: str  # "text" | "pair" | "rule" | "banner" | "space"
    text: str = ""
    right: str = ""
    size: int = 24
    bold: bool = False
    align: str = "left"  # "left" | "center" | "right"
    dashed: bool = False
    double: bool = False
    height: int = 12


def blocks_from_plain_text(text: str, *, title: str | None = None, font_size: int = 24) -> list[ReceiptBlock]:
    blocks: list[ReceiptBlock] = []
    if title and title.strip():
        blocks.append(ReceiptBlock(kind="banner", text=title.strip(), size=max(font_size + 6, 30), bold=True, align="center"))
        blocks.append(ReceiptBlock(kind="space", height=10))
    for raw_line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        stripped = raw_line.strip()
        if not stripped:
            blocks.append(ReceiptBlock(kind="space", height=max(10, font_size // 2)))
        elif re.fullmatch(r"={4,}", stripped):
            blocks.append(ReceiptBlock(kind="rule", double=True))
        elif re.fullmatch(r"-{4,}", stripped):
            blocks.append(ReceiptBlock(kind="rule", dashed=True))
        elif "\t" in raw_line:
            left, right = raw_line.split("\t", 1)
            blocks.append(ReceiptBlock(kind="pair", text=left.strip(), right=right.strip(), size=font_size))
        else:
            blocks.append(ReceiptBlock(kind="text", text=raw_line, size=font_size))
    return blocks


def blocks_from_json_lines(lines: Sequence[Any], *, default_size: int = 24) -> list[ReceiptBlock]:
    blocks: list[ReceiptBlock] = []
    for item in lines:
        if isinstance(item, str):
            blocks.extend(blocks_from_plain_text(item, font_size=default_size))
            continue
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or ("pair" if "right" in item else "text"))
        if kind == "rule":
            blocks.append(ReceiptBlock(kind="rule", dashed=bool(item.get("dashed", False)), double=bool(item.get("double", False))))
        elif kind == "space":
            blocks.append(ReceiptBlock(kind="space", height=max(4, min(200, int(item.get("height", 12))))))
        elif kind == "banner":
            blocks.append(
                ReceiptBlock(
                    kind="banner",
                    text=str(item.get("text", "")),
                    size=max(16, min(64, int(item.get("size", 30)))),
                    bold=bool(item.get("bold", True)),
                    align=str(item.get("align", "center")),
                )
            )
        elif kind == "pair":
            blocks.append(
                ReceiptBlock(
                    kind="pair",
                    text=str(item.get("left", item.get("text", ""))),
                    right=str(item.get("right", "")),
                    size=max(16, min(64, int(item.get("size", default_size)))),
                    bold=bool(item.get("bold", False)),
                )
            )
        else:
            blocks.append(
                ReceiptBlock(
                    kind="text",
                    text=str(item.get("text", "")),
                    size=max(16, min(64, int(item.get("size", default_size)))),
                    bold=bool(item.get("bold", False)),
                    align=str(item.get("align", "left")),
                )
            )
    return blocks


class _CoreTextMacRenderer:
    """macOS 原生 CoreGraphics + CoreText 576px 灰度渲染器（零额外 pip 依赖，原生支持苹方/黑体中文）。"""

    def __init__(self) -> None:
        if sys.platform != "darwin":
            raise RuntimeError("CoreText 仅在 macOS 可用")
        cf_path = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
        cg_path = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
        ct_path = "/System/Library/Frameworks/CoreText.framework/CoreText"
        self.cf = ctypes.CDLL(cf_path)
        self.cg = ctypes.CDLL(cg_path)
        self.ct = ctypes.CDLL(ct_path)
        self._bind()
        self._fonts: dict[tuple[int, bool], ctypes.c_void_p] = {}
        self._attr_dict_cache: dict[tuple[int, bool], ctypes.c_void_p] = {}

    def _bind(self) -> None:
        c_vp = ctypes.c_void_p
        c_dbl = ctypes.c_double
        c_long = ctypes.c_long
        c_size = ctypes.c_size_t
        c_u32 = ctypes.c_uint32

        class CGPoint(ctypes.Structure):
            _fields_ = [("x", c_dbl), ("y", c_dbl)]

        class CGSize(ctypes.Structure):
            _fields_ = [("width", c_dbl), ("height", c_dbl)]

        class CGRect(ctypes.Structure):
            _fields_ = [("origin", CGPoint), ("size", CGSize)]

        class CGAffineTransform(ctypes.Structure):
            _fields_ = [("a", c_dbl), ("b", c_dbl), ("c", c_dbl), ("d", c_dbl), ("tx", c_dbl), ("ty", c_dbl)]

        class CFRange(ctypes.Structure):
            _fields_ = [("location", c_long), ("length", c_long)]

        self.CGPoint = CGPoint
        self.CGSize = CGSize
        self.CGRect = CGRect
        self.CGAffineTransform = CGAffineTransform
        self.CFRange = CFRange
        self.IDENTITY = CGAffineTransform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)

        # CoreFoundation
        self.cf.CFStringCreateWithCString.argtypes = [c_vp, ctypes.c_char_p, c_u32]
        self.cf.CFStringCreateWithCString.restype = c_vp
        self.cf.CFStringGetLength.argtypes = [c_vp]
        self.cf.CFStringGetLength.restype = c_long
        self.cf.CFDictionaryCreate.argtypes = [c_vp, ctypes.POINTER(c_vp), ctypes.POINTER(c_vp), c_long, c_vp, c_vp]
        self.cf.CFDictionaryCreate.restype = c_vp
        self.cf.CFAttributedStringCreate.argtypes = [c_vp, c_vp, c_vp]
        self.cf.CFAttributedStringCreate.restype = c_vp
        self.cf.CFRelease.argtypes = [c_vp]
        self.cf.CFRelease.restype = None

        self.kCFTypeDictionaryKeyCallBacks = c_vp.in_dll(self.cf, "kCFTypeDictionaryKeyCallBacks")
        self.kCFTypeDictionaryValueCallBacks = c_vp.in_dll(self.cf, "kCFTypeDictionaryValueCallBacks")
        self.kCFBooleanTrue = c_vp.in_dll(self.cf, "kCFBooleanTrue")

        # CoreGraphics
        self.cg.CGColorSpaceCreateDeviceGray.argtypes = []
        self.cg.CGColorSpaceCreateDeviceGray.restype = c_vp
        self.cg.CGColorSpaceRelease.argtypes = [c_vp]
        self.cg.CGColorSpaceRelease.restype = None
        self.cg.CGBitmapContextCreate.argtypes = [c_vp, c_size, c_size, c_size, c_size, c_vp, c_u32]
        self.cg.CGBitmapContextCreate.restype = c_vp
        self.cg.CGContextRelease.argtypes = [c_vp]
        self.cg.CGContextRelease.restype = None
        self.cg.CGContextSetGrayFillColor.argtypes = [c_vp, c_dbl, c_dbl]
        self.cg.CGContextSetGrayFillColor.restype = None
        self.cg.CGContextSetGrayStrokeColor.argtypes = [c_vp, c_dbl, c_dbl]
        self.cg.CGContextSetGrayStrokeColor.restype = None
        self.cg.CGContextFillRect.argtypes = [c_vp, CGRect]
        self.cg.CGContextFillRect.restype = None
        self.cg.CGContextSetTextMatrix.argtypes = [c_vp, CGAffineTransform]
        self.cg.CGContextSetTextMatrix.restype = None
        self.cg.CGContextSetTextPosition.argtypes = [c_vp, c_dbl, c_dbl]
        self.cg.CGContextSetTextPosition.restype = None
        self.cg.CGContextSetShouldAntialias.argtypes = [c_vp, ctypes.c_bool]
        self.cg.CGContextSetShouldAntialias.restype = None
        self.cg.CGContextSetAllowsFontSmoothing.argtypes = [c_vp, ctypes.c_bool]
        self.cg.CGContextSetAllowsFontSmoothing.restype = None

        # CoreText
        self.ct.CTFontCreateWithName.argtypes = [c_vp, c_dbl, c_vp]
        self.ct.CTFontCreateWithName.restype = c_vp
        self.ct.CTTypesetterCreateWithAttributedString.argtypes = [c_vp]
        self.ct.CTTypesetterCreateWithAttributedString.restype = c_vp
        self.ct.CTTypesetterSuggestLineBreak.argtypes = [c_vp, c_long, c_dbl]
        self.ct.CTTypesetterSuggestLineBreak.restype = c_long
        self.ct.CTTypesetterCreateLine.argtypes = [c_vp, CFRange]
        self.ct.CTTypesetterCreateLine.restype = c_vp
        self.ct.CTLineCreateWithAttributedString.argtypes = [c_vp]
        self.ct.CTLineCreateWithAttributedString.restype = c_vp
        self.ct.CTLineGetTypographicBounds.argtypes = [c_vp, ctypes.POINTER(c_dbl), ctypes.POINTER(c_dbl), ctypes.POINTER(c_dbl)]
        self.ct.CTLineGetTypographicBounds.restype = c_dbl
        self.ct.CTLineDraw.argtypes = [c_vp, c_vp]
        self.ct.CTLineDraw.restype = None

        self.kCTFontAttributeName = c_vp.in_dll(self.ct, "kCTFontAttributeName")
        self.kCTForegroundColorFromContextAttributeName = c_vp.in_dll(self.ct, "kCTForegroundColorFromContextAttributeName")

    def _cfstr(self, s: str) -> ctypes.c_void_p:
        return self.cf.CFStringCreateWithCString(None, s.encode("utf-8"), 0x08000100)

    def _attrs(self, size: int, bold: bool) -> ctypes.c_void_p:
        key = (size, bold)
        cached = self._attr_dict_cache.get(key)
        if cached:
            return cached
        names = (
            ("PingFangSC-Semibold", "STHeitiSC-Medium", "HiraginoSansGB-W6", "Helvetica-Bold")
            if bold
            else ("PingFangSC-Regular", "STHeitiSC-Light", "HiraginoSansGB-W3", "Helvetica")
        )
        font = None
        for name in names:
            cf_name = self._cfstr(name)
            try:
                cand = self.ct.CTFontCreateWithName(cf_name, float(size), None)
            finally:
                self.cf.CFRelease(cf_name)
            if cand:
                font = cand
                break
        if not font:
            raise RuntimeError("无法在 macOS CoreText 中加载中文字体")
        self._fonts[key] = font
        keys = (ctypes.c_void_p * 2)(self.kCTFontAttributeName.value, self.kCTForegroundColorFromContextAttributeName.value)
        vals = (ctypes.c_void_p * 2)(font, self.kCFBooleanTrue.value)
        attrs = self.cf.CFDictionaryCreate(
            None,
            keys,
            vals,
            2,
            ctypes.byref(self.kCFTypeDictionaryKeyCallBacks),
            ctypes.byref(self.kCFTypeDictionaryValueCallBacks),
        )
        self._attr_dict_cache[key] = attrs
        return attrs

    def _measure_single(self, text: str, size: int, bold: bool) -> tuple[float, float, float]:
        cf_s = self._cfstr(text)
        attr = self.cf.CFAttributedStringCreate(None, cf_s, self._attrs(size, bold))
        line = self.ct.CTLineCreateWithAttributedString(attr)
        ascent = ctypes.c_double(0.0)
        descent = ctypes.c_double(0.0)
        leading = ctypes.c_double(0.0)
        w = float(self.ct.CTLineGetTypographicBounds(line, ctypes.byref(ascent), ctypes.byref(descent), ctypes.byref(leading)))
        self.cf.CFRelease(line)
        self.cf.CFRelease(attr)
        self.cf.CFRelease(cf_s)
        return w, float(ascent.value), float(descent.value)

    def _wrap_lines(self, text: str, size: int, bold: bool, max_width: float) -> list[tuple[ctypes.c_void_p, float, float, float]]:
        """返回 [(CTLine, width, ascent, descent), ...]；调用方负责 CFRelease(CTLine)。"""
        if not text:
            return []
        cf_s = self._cfstr(text)
        total_len = int(self.cf.CFStringGetLength(cf_s))
        attr = self.cf.CFAttributedStringCreate(None, cf_s, self._attrs(size, bold))
        ts = self.ct.CTTypesetterCreateWithAttributedString(attr)
        out: list[tuple[ctypes.c_void_p, float, float, float]] = []
        idx = 0
        try:
            while idx < total_len:
                count = int(self.ct.CTTypesetterSuggestLineBreak(ts, idx, float(max_width)))
                if count <= 0:
                    count = 1
                line = self.ct.CTTypesetterCreateLine(ts, self.CFRange(idx, count))
                ascent = ctypes.c_double(0.0)
                descent = ctypes.c_double(0.0)
                leading = ctypes.c_double(0.0)
                w = float(self.ct.CTLineGetTypographicBounds(line, ctypes.byref(ascent), ctypes.byref(descent), ctypes.byref(leading)))
                out.append((line, w, float(ascent.value), float(descent.value)))
                idx += count
        finally:
            self.cf.CFRelease(ts)
            self.cf.CFRelease(attr)
            self.cf.CFRelease(cf_s)
        return out

    def render(self, blocks: Sequence[ReceiptBlock], *, width: int = RECEIPT_WIDTH_DOTS, margin_x: int = 12, line_gap: int = 8) -> tuple[bytes, int, int]:
        content_w = float(width - margin_x * 2)
        ops: list[tuple[str, Any]] = []
        y = 10.0
        to_release: list[ctypes.c_void_p] = []

        try:
            for b in blocks:
                if b.kind == "space":
                    y += float(b.height)
                elif b.kind == "rule":
                    y += 8.0
                    ops.append(("rule", (y, b.dashed, b.double)))
                    y += 12.0 if b.double else 8.0
                elif b.kind == "banner":
                    pad_y = 10.0
                    lines = self._wrap_lines(b.text, b.size, b.bold, content_w - 24.0)
                    for line, _, _, _ in lines:
                        to_release.append(line)
                    box_h = pad_y * 2 + sum(max(float(b.size), asc + desc) for _, _, asc, desc in lines) + max(0, len(lines) - 1) * 6.0
                    ops.append(("banner", (y, box_h, lines, pad_y, b.size)))
                    y += box_h + float(line_gap)
                elif b.kind == "pair":
                    rw, rasc, rdesc = self._measure_single(b.right, b.size, b.bold)
                    gap = 12.0
                    left_max = content_w - rw - gap
                    if left_max >= 80.0:
                        lw, lasc, ldesc = self._measure_single(b.text, b.size, b.bold)
                        if lw <= left_max:
                            llines = self._wrap_lines(b.text, b.size, b.bold, content_w)
                            rlines = self._wrap_lines(b.right, b.size, b.bold, content_w)
                            for ln, _, _, _ in llines + rlines:
                                to_release.append(ln)
                            row_h = max(float(b.size), lasc + ldesc, rasc + rdesc)
                            if llines:
                                ops.append(("line", (float(margin_x), y, llines[0][0], llines[0][2], False)))
                            if rlines:
                                ops.append(("line", (float(width - margin_x) - rlines[0][1], y, rlines[0][0], rlines[0][2], False)))
                            y += row_h + float(line_gap)
                            continue
                    # 左边较长：先折行画左，再靠右画右
                    llines = self._wrap_lines(b.text, b.size, b.bold, content_w)
                    rlines = self._wrap_lines(b.right, b.size, b.bold, content_w)
                    for ln, _, _, _ in llines + rlines:
                        to_release.append(ln)
                    for ln, _, asc, desc in llines:
                        ops.append(("line", (float(margin_x), y, ln, asc, False)))
                        y += max(float(b.size), asc + desc) + 4.0
                    for ln, w_px, asc, desc in rlines:
                        ops.append(("line", (float(width - margin_x) - w_px, y, ln, asc, False)))
                        y += max(float(b.size), asc + desc) + float(line_gap)
                else:
                    lines = self._wrap_lines(b.text, b.size, b.bold, content_w)
                    for ln, _, _, _ in lines:
                        to_release.append(ln)
                    for ln, w_px, asc, desc in lines:
                        if b.align == "center":
                            x = max(float(margin_x), (float(width) - w_px) / 2.0)
                        elif b.align == "right":
                            x = max(float(margin_x), float(width - margin_x) - w_px)
                        else:
                            x = float(margin_x)
                        ops.append(("line", (x, y, ln, asc, False)))
                        y += max(float(b.size), asc + desc) + float(line_gap)

            height = max(32, int(y + 12.0))
            if height > MAX_RASTER_HEIGHT_DOTS:
                raise ValueError(f"单据渲染高度 {height} 点超过上限 {MAX_RASTER_HEIGHT_DOTS}")

            buf = (ctypes.c_ubyte * (width * height))()
            cs = self.cg.CGColorSpaceCreateDeviceGray()
            ctx = self.cg.CGBitmapContextCreate(ctypes.byref(buf), width, height, 8, width, cs, 0)
            try:
                self.cg.CGContextSetShouldAntialias(ctx, True)
                self.cg.CGContextSetAllowsFontSmoothing(ctx, False)
                self.cg.CGContextSetGrayFillColor(ctx, 1.0, 1.0)
                self.cg.CGContextFillRect(ctx, self.CGRect(self.CGPoint(0.0, 0.0), self.CGSize(float(width), float(height))))
                self.cg.CGContextSetTextMatrix(ctx, self.IDENTITY)

                for kind, payload in ops:
                    if kind == "rule":
                        ry, dashed, double = payload
                        self.cg.CGContextSetGrayFillColor(ctx, 0.0, 1.0)
                        cg_y = float(height) - ry
                        if dashed:
                            x = float(margin_x)
                            while x < float(width - margin_x):
                                seg = min(8.0, float(width - margin_x) - x)
                                self.cg.CGContextFillRect(ctx, self.CGRect(self.CGPoint(x, cg_y - 2.0), self.CGSize(seg, 2.0)))
                                x += 14.0
                        else:
                            self.cg.CGContextFillRect(ctx, self.CGRect(self.CGPoint(float(margin_x), cg_y - 2.0), self.CGSize(content_w, 2.0)))
                            if double:
                                self.cg.CGContextFillRect(ctx, self.CGRect(self.CGPoint(float(margin_x), cg_y - 6.0), self.CGSize(content_w, 2.0)))
                    elif kind == "banner":
                        by, box_h, lines, pad_y, fsize = payload
                        cg_bottom = float(height) - by - box_h
                        self.cg.CGContextSetGrayFillColor(ctx, 0.0, 1.0)
                        self.cg.CGContextFillRect(ctx, self.CGRect(self.CGPoint(float(margin_x), cg_bottom), self.CGSize(content_w, box_h)))
                        self.cg.CGContextSetGrayFillColor(ctx, 1.0, 1.0)
                        cy = by + pad_y
                        for ln, w_px, asc, desc in lines:
                            x = max(float(margin_x + 8), (float(width) - w_px) / 2.0)
                            self.cg.CGContextSetTextPosition(ctx, x, float(height) - cy - asc)
                            self.ct.CTLineDraw(ln, ctx)
                            cy += max(float(fsize), asc + desc) + 6.0
                    elif kind == "line":
                        x, ly, ln, asc, is_white = payload
                        self.cg.CGContextSetGrayFillColor(ctx, 1.0 if is_white else 0.0, 1.0)
                        self.cg.CGContextSetTextPosition(ctx, x, float(height) - ly - asc)
                        self.ct.CTLineDraw(ln, ctx)
            finally:
                self.cg.CGContextRelease(ctx)
                self.cg.CGColorSpaceRelease(cs)
            mono = gray_to_mono(bytes(buf), width, height, threshold=165)
            return mono, width, height
        finally:
            for ln in to_release:
                self.cf.CFRelease(ln)


_MAC_RENDERER: _CoreTextMacRenderer | None = None


def _render_with_pillow(blocks: Sequence[ReceiptBlock], *, width: int = RECEIPT_WIDTH_DOTS, margin_x: int = 12, line_gap: int = 8) -> tuple[bytes, int, int]:
    from PIL import Image, ImageDraw, ImageFont  # type: ignore

    font_candidates_reg = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    ]
    font_candidates_bold = [
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    ]

    def load_font(size: int, bold: bool) -> Any:
        for path in (font_candidates_bold if bold else font_candidates_reg):
            if os.path.exists(path):
                try:
                    return ImageFont.truetype(path, size=size)
                except Exception:
                    continue
        return ImageFont.load_default()

    dummy = Image.new("L", (width, 16), 255)
    meas = ImageDraw.Draw(dummy)
    content_w = width - margin_x * 2

    def text_w(s: str, font: Any) -> float:
        box = meas.textbbox((0, 0), s, font=font)
        return float(box[2] - box[0])

    def text_h(s: str, font: Any, size: int) -> float:
        box = meas.textbbox((0, 0), s or "汉", font=font)
        return max(float(size), float(box[3] - box[1]))

    def wrap(s: str, font: Any, max_w: float) -> list[str]:
        if not s:
            return []
        out: list[str] = []
        cur = ""
        for ch in s:
            cand = cur + ch
            if cur and text_w(cand, font) > max_w:
                out.append(cur)
                cur = ch
            else:
                cur = cand
        if cur:
            out.append(cur)
        return out

    # 第一遍算总高度，绝不设固定纸张高度
    draw_ops: list[tuple[str, Any]] = []
    y = 10.0
    for b in blocks:
        if b.kind == "space":
            y += float(b.height)
        elif b.kind == "rule":
            y += 8.0
            draw_ops.append(("rule", (y, b.dashed, b.double)))
            y += 12.0 if b.double else 8.0
        elif b.kind == "banner":
            font = load_font(b.size, b.bold)
            lines = wrap(b.text, font, content_w - 24)
            pad_y = 10.0
            lh = [text_h(ln, font, b.size) for ln in lines]
            box_h = pad_y * 2 + sum(lh) + max(0, len(lines) - 1) * 6.0
            draw_ops.append(("banner", (y, box_h, lines, lh, font, pad_y)))
            y += box_h + line_gap
        elif b.kind == "pair":
            font = load_font(b.size, b.bold)
            rw = text_w(b.right, font)
            if text_w(b.text, font) + 12 + rw <= content_w:
                h = max(text_h(b.text, font, b.size), text_h(b.right, font, b.size))
                draw_ops.append(("text", (margin_x, y, b.text, font, 0)))
                draw_ops.append(("text", (width - margin_x - rw, y, b.right, font, 0)))
                y += h + line_gap
            else:
                for ln in wrap(b.text, font, content_w):
                    draw_ops.append(("text", (margin_x, y, ln, font, 0)))
                    y += text_h(ln, font, b.size) + 4.0
                for ln in wrap(b.right, font, content_w):
                    lw = text_w(ln, font)
                    draw_ops.append(("text", (width - margin_x - lw, y, ln, font, 0)))
                    y += text_h(ln, font, b.size) + line_gap
        else:
            font = load_font(b.size, b.bold)
            for ln in wrap(b.text, font, content_w):
                lw = text_w(ln, font)
                x = (width - lw) / 2 if b.align == "center" else (width - margin_x - lw if b.align == "right" else margin_x)
                draw_ops.append(("text", (max(margin_x, x), y, ln, font, 0)))
                y += text_h(ln, font, b.size) + line_gap

    height = max(32, int(y + 12))
    if height > MAX_RASTER_HEIGHT_DOTS:
        raise ValueError(f"单据渲染高度 {height} 点超过上限 {MAX_RASTER_HEIGHT_DOTS}")
    img = Image.new("L", (width, height), 255)
    draw = ImageDraw.Draw(img)
    for kind, payload in draw_ops:
        if kind == "rule":
            ry, dashed, double = payload
            if dashed:
                x = margin_x
                while x < width - margin_x:
                    draw.rectangle((x, ry, min(width - margin_x, x + 8), ry + 1), fill=0)
                    x += 14
            else:
                draw.rectangle((margin_x, ry, width - margin_x, ry + 1), fill=0)
                if double:
                    draw.rectangle((margin_x, ry + 4, width - margin_x, ry + 5), fill=0)
        elif kind == "banner":
            by, box_h, lines, lh, font, pad_y = payload
            draw.rectangle((margin_x, by, width - margin_x, by + box_h), fill=0)
            cy = by + pad_y
            for ln, h in zip(lines, lh):
                lw = text_w(ln, font)
                draw.text((max(margin_x + 8, (width - lw) / 2), cy), ln, fill=255, font=font)
                cy += h + 6.0
        elif kind == "text":
            x, ty, ln, font, color = payload
            draw.text((x, ty), ln, fill=color, font=font)
    return gray_to_mono(img.tobytes(), width, height, threshold=165), width, height


def _render_portable_fallback(blocks: Sequence[ReceiptBlock], *, width: int = RECEIPT_WIDTH_DOTS) -> tuple[bytes, int, int]:
    """无 macOS CoreText 且无 Pillow 时的极简占位位图（仅供非 macOS 离线单测兜底）。"""
    rows: list[bytes] = []
    stride = width // 8
    white = b"\x00" * stride
    black = b"\xff" * stride
    stripe = bytes(0xAA if i % 2 == 0 else 0x55 for i in range(stride))
    for b in blocks:
        if b.kind == "space":
            rows.extend([white] * max(4, b.height))
        elif b.kind == "rule":
            rows.extend([white, white, stripe if b.dashed else black, stripe if b.dashed else black, white, white])
        elif b.kind == "banner":
            rows.extend([black] * 24)
            rows.extend([white] * 6)
        else:
            line_count = max(1, (len(b.text) + len(b.right) + 23) // 24)
            for _ in range(line_count):
                rows.extend([white] * 4)
                rows.extend([stripe] * max(8, b.size // 2))
                rows.extend([white] * 4)
    if not rows:
        rows = [white] * 32
    return b"".join(rows), width, len(rows)


def render_blocks_to_mono(blocks: Sequence[ReceiptBlock], *, width: int = RECEIPT_WIDTH_DOTS) -> tuple[bytes, int, int]:
    """将单据结构化块（含中文）渲染为 576 点宽动态高度 1-bit 黑白位图。"""
    global _MAC_RENDERER
    if sys.platform == "darwin":
        try:
            if _MAC_RENDERER is None:
                _MAC_RENDERER = _CoreTextMacRenderer()
            return _MAC_RENDERER.render(blocks, width=width)
        except Exception:
            pass
    try:
        return _render_with_pillow(blocks, width=width)
    except Exception:
        return _render_portable_fallback(blocks, width=width)


def build_test_receipt_blocks(kind: str) -> list[ReceiptBlock]:
    """内置验收样张：short（紧凑短单）与 long（45+ 项超长单，验证绝不分页断开、末尾自动切纸）。"""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    if kind == "short":
        return [
            ReceiptBlock(kind="banner", text="汤崎 · 80mm 短单验收", size=28, bold=True, align="center"),
            ReceiptBlock(kind="pair", text="设备", right="EPSON TM-T83III", size=22),
            ReceiptBlock(kind="pair", text="宽度 / 精度", right="576 点 · 203 dpi", size=22),
            ReceiptBlock(kind="pair", text="切纸方式", right="GS V B 0 自适应半切", size=22),
            ReceiptBlock(kind="rule", dashed=True),
            ReceiptBlock(kind="pair", text="老椰清补凉 ×1", right="¥28.00", size=24, bold=True),
            ReceiptBlock(kind="rule", double=True),
            ReceiptBlock(kind="pair", text="合计实付", right="¥28.00", size=28, bold=True),
            ReceiptBlock(kind="text", text=f"验收时间：{now}", size=20, align="center"),
            ReceiptBlock(kind="text", text="短单末尾应紧贴内容自动半切，不留固定纸高空白。", size=20, align="center"),
        ]
    # long：约 350mm+ 超长消费单（超过 200mm / A4 297mm 固定纸高），验证全程连续不断开
    blocks: list[ReceiptBlock] = [
        ReceiptBlock(kind="banner", text="汤崎 · 80mm 长单连续验收", size=28, bold=True, align="center"),
        ReceiptBlock(kind="pair", text="验收单号", right="ACCEPT-LONG-001", size=22),
        ReceiptBlock(kind="pair", text="打印方式", right="PyUSB 直连 · GS v 0 位图", size=22),
        ReceiptBlock(kind="pair", text="验收时间", right=now, size=22),
        ReceiptBlock(kind="rule", double=True),
        ReceiptBlock(kind="pair", text="消费项目明细（共 60 项）", right="金额", size=22, bold=True),
        ReceiptBlock(kind="rule", dashed=True),
    ]
    sample_names = [
        "男士浴资门票",
        "女士浴资门票",
        "中式古法推拿 60 分钟",
        "泰式精油舒缓 90 分钟",
        "足底反射理疗",
        "老椰清补凉（少冰）",
        "鲜榨橙汁（常温）",
        "港式冻柠茶",
        "手工虾饺皇",
        "干炒牛河",
        "时令鲜果拼盘",
        "养生炖汤",
        "手剥山核桃",
        "独立棋牌包房 2 小时",
        "头疗采耳护理",
    ]
    total_fen = 0
    for i in range(1, 61):
        name = sample_names[(i - 1) % len(sample_names)]
        price_fen = (28 + (i % 9) * 15) * 100
        total_fen += price_fen
        blocks.append(ReceiptBlock(kind="pair", text=f"{i:02d}. {name}", right=f"¥{price_fen // 100}.{price_fen % 100:02d}", size=22))
    blocks.extend(
        [
            ReceiptBlock(kind="rule", double=True),
            ReceiptBlock(kind="pair", text="长单合计（60 项）", right=f"¥{total_fen // 100}.{total_fen % 100:02d}", size=28, bold=True),
            ReceiptBlock(kind="rule", dashed=True),
            ReceiptBlock(kind="text", text="全程应为一张完整 80mm 连续小票，跨过传统固定纸高仍无分页断层，仅在最末尾执行一次 GS V B 0 自动半切。", size=20, align="center"),
        ]
    )
    return blocks


# ───────────────────────── PyUSB 直连驱动（按 VID 自动枚举 bulk OUT，不写死 PID） ─────────────────────────


@dataclass
class UsbPrinterInfo:
    vid: int
    pid: int
    bus: int | None
    address: int | None
    interface: int
    endpoint_out: int
    endpoint_in: int | None
    max_packet_size: int
    manufacturer: str
    product: str
    serial: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "vid": f"0x{self.vid:04X}",
            "pid": f"0x{self.pid:04X}",
            "bus": self.bus,
            "address": self.address,
            "interface": self.interface,
            "endpointOut": f"0x{self.endpoint_out:02X}",
            "endpointIn": f"0x{self.endpoint_in:02X}" if self.endpoint_in is not None else None,
            "maxPacketSize": self.max_packet_size,
            "manufacturer": self.manufacturer,
            "product": self.product,
            "serial": self.serial,
        }


def _safe_usb_str(usb_util: Any, dev: Any, idx: int | None) -> str:
    if not idx:
        return ""
    try:
        val = usb_util.get_string(dev, idx)
        return str(val).strip() if val else ""
    except Exception:
        return ""


def _find_bulk_interface(usb_util: Any, dev: Any) -> tuple[Any, Any, Any | None] | None:
    """自动寻找带 BULK OUT 端点的接口（优先 USB Printer Class 0x07），不写死 PID 或接口号。"""
    try:
        cfg = dev.get_active_configuration()
    except Exception:
        try:
            cfg = dev[0]
        except Exception:
            return None

    printer_match: tuple[Any, Any, Any | None] | None = None
    fallback_match: tuple[Any, Any, Any | None] | None = None
    for intf in cfg:
        ep_out = None
        ep_in = None
        for ep in intf:
            if usb_util.endpoint_type(ep.bmAttributes) != usb_util.ENDPOINT_TYPE_BULK:
                continue
            direction = usb_util.endpoint_direction(ep.bEndpointAddress)
            if direction == usb_util.ENDPOINT_OUT and ep_out is None:
                ep_out = ep
            elif direction == usb_util.ENDPOINT_IN and ep_in is None:
                ep_in = ep
        if ep_out is not None:
            cand = (intf, ep_out, ep_in)
            if getattr(intf, "bInterfaceClass", None) == 0x07:
                printer_match = cand
                break
            if fallback_match is None:
                fallback_match = cand
    return printer_match or fallback_match


class PyUsbTransport:
    """Mac 端 PyUSB + libusb-package 直连通道（支持 --dry-run-dir 离线测试）。"""

    def __init__(
        self,
        *,
        vid: int = DEFAULT_VID,
        serial: str | None = None,
        dry_run_dir: str | None = None,
        timeout_ms: int = USB_WRITE_TIMEOUT_MS,
        chunk_bytes: int = USB_WRITE_CHUNK_BYTES,
    ) -> None:
        self.vid = vid
        self.serial = serial.strip() if serial else None
        self.dry_run_dir = Path(dry_run_dir) if dry_run_dir else None
        self.timeout_ms = timeout_ms
        self.chunk_bytes = chunk_bytes
        self._lock = threading.Lock()
        self._job_seq = 0

    def _load_usb(self) -> tuple[Any, Any, Any]:
        import usb.core  # type: ignore
        import usb.util  # type: ignore

        backend = None
        try:
            import libusb_package  # type: ignore

            backend = libusb_package.get_libusb1_backend()
        except Exception:
            backend = None
        return usb.core, usb.util, backend

    def list_printers(self) -> list[UsbPrinterInfo]:
        if self.dry_run_dir is not None:
            return [
                UsbPrinterInfo(
                    vid=self.vid,
                    pid=0x0000,
                    bus=0,
                    address=0,
                    interface=0,
                    endpoint_out=0x01,
                    endpoint_in=0x82,
                    max_packet_size=64,
                    manufacturer="EPSON (dry-run)",
                    product="TM-T83III (dry-run)",
                    serial=self.serial or "DRY-RUN",
                )
            ]
        usb_core, usb_util, backend = self._load_usb()
        devices = list(usb_core.find(find_all=True, idVendor=self.vid, backend=backend) or [])
        results: list[UsbPrinterInfo] = []
        for dev in devices:
            try:
                match = _find_bulk_interface(usb_util, dev)
                if match is None:
                    continue
                intf, ep_out, ep_in = match
                serial_str = _safe_usb_str(usb_util, dev, getattr(dev, "iSerialNumber", None))
                if self.serial and serial_str.lower() != self.serial.lower():
                    continue
                results.append(
                    UsbPrinterInfo(
                        vid=int(dev.idVendor),
                        pid=int(dev.idProduct),
                        bus=getattr(dev, "bus", None),
                        address=getattr(dev, "address", None),
                        interface=int(intf.bInterfaceNumber),
                        endpoint_out=int(ep_out.bEndpointAddress),
                        endpoint_in=int(ep_in.bEndpointAddress) if ep_in is not None else None,
                        max_packet_size=int(getattr(ep_out, "wMaxPacketSize", 64) or 64),
                        manufacturer=_safe_usb_str(usb_util, dev, getattr(dev, "iManufacturer", None)),
                        product=_safe_usb_str(usb_util, dev, getattr(dev, "iProduct", None)),
                        serial=serial_str,
                    )
                )
            finally:
                try:
                    usb_util.dispose_resources(dev)
                except Exception:
                    pass
        return results

    def status_summary(self) -> dict[str, Any]:
        try:
            printers = self.list_printers()
        except Exception as exc:
            return {
                "connected": False,
                "error": str(exc),
                "vid": f"0x{self.vid:04X}",
                "serialFilter": self.serial,
                "dryRun": self.dry_run_dir is not None,
            }
        if not printers:
            return {
                "connected": False,
                "error": f"未检测到 VID 0x{self.vid:04X} 的 USB 小票打印机" + (f"（序列号 {self.serial}）" if self.serial else ""),
                "vid": f"0x{self.vid:04X}",
                "serialFilter": self.serial,
                "dryRun": self.dry_run_dir is not None,
            }
        first = printers[0]
        return {
            "connected": True,
            "dryRun": self.dry_run_dir is not None,
            "count": len(printers),
            "printer": first.to_dict(),
        }

    def send(self, data: bytes, *, preview_pbm: bytes | None = None) -> dict[str, Any]:
        if not data:
            raise ValueError("待发送 ESC/POS 数据为空")
        with self._lock:
            self._job_seq += 1
            if self.dry_run_dir is not None:
                self.dry_run_dir.mkdir(parents=True, exist_ok=True)
                stem = f"job-{int(time.time() * 1000)}-{self._job_seq:04d}"
                bin_path = self.dry_run_dir / f"{stem}.bin"
                bin_path.write_bytes(data)
                pbm_path = None
                if preview_pbm is not None:
                    pbm_path = self.dry_run_dir / f"{stem}.pbm"
                    pbm_path.write_bytes(preview_pbm)
                return {
                    "bytesWritten": len(data),
                    "dryRun": True,
                    "binFile": str(bin_path),
                    "pbmFile": str(pbm_path) if pbm_path else None,
                }
            return self._send_usb_locked(data)

    def _send_usb_locked(self, data: bytes) -> dict[str, Any]:
        usb_core, usb_util, backend = self._load_usb()
        devices = list(usb_core.find(find_all=True, idVendor=self.vid, backend=backend) or [])
        target_dev = None
        target_info: UsbPrinterInfo | None = None
        for dev in devices:
            match = _find_bulk_interface(usb_util, dev)
            if match is None:
                try:
                    usb_util.dispose_resources(dev)
                except Exception:
                    pass
                continue
            intf, ep_out, ep_in = match
            serial_str = _safe_usb_str(usb_util, dev, getattr(dev, "iSerialNumber", None))
            if self.serial and serial_str.lower() != self.serial.lower():
                try:
                    usb_util.dispose_resources(dev)
                except Exception:
                    pass
                continue
            target_dev = dev
            target_info = UsbPrinterInfo(
                vid=int(dev.idVendor),
                pid=int(dev.idProduct),
                bus=getattr(dev, "bus", None),
                address=getattr(dev, "address", None),
                interface=int(intf.bInterfaceNumber),
                endpoint_out=int(ep_out.bEndpointAddress),
                endpoint_in=int(ep_in.bEndpointAddress) if ep_in is not None else None,
                max_packet_size=int(getattr(ep_out, "wMaxPacketSize", 64) or 64),
                manufacturer=_safe_usb_str(usb_util, dev, getattr(dev, "iManufacturer", None)),
                product=_safe_usb_str(usb_util, dev, getattr(dev, "iProduct", None)),
                serial=serial_str,
            )
            # 清理其余枚举句柄
            for other in devices:
                if other is not dev:
                    try:
                        usb_util.dispose_resources(other)
                    except Exception:
                        pass
            break

        if target_dev is None or target_info is None:
            raise RuntimeError(
                f"未找到 VID 0x{self.vid:04X} 的 USB 打印机"
                + (f"（序列号 {self.serial}）" if self.serial else "")
                + "；请确认电源已开、USB 线已接牢且未残留占用该设备的 CUPS 打印队列。"
            )

        intf_num = target_info.interface
        claimed = False
        try:
            try:
                if target_dev.is_kernel_driver_active(intf_num):
                    target_dev.detach_kernel_driver(intf_num)
            except (NotImplementedError, Exception):
                pass
            try:
                target_dev.get_active_configuration()
            except Exception:
                try:
                    target_dev.set_configuration()
                except Exception:
                    pass
            usb_util.claim_interface(target_dev, intf_num)
            claimed = True

            # 重新获取当前配置的 bulk OUT 端点对象
            match = _find_bulk_interface(usb_util, target_dev)
            if match is None:
                raise RuntimeError("USB 打印机接口缺少 bulk OUT 端点")
            _, ep_out, _ = match

            written_total = 0
            mv = memoryview(data)
            while written_total < len(data):
                chunk = mv[written_total : written_total + self.chunk_bytes]
                n = int(ep_out.write(chunk, timeout=self.timeout_ms))
                if n <= 0:
                    raise RuntimeError(f"USB bulk OUT 写入中断（已发 {written_total}/{len(data)} 字节）")
                written_total += n

            return {
                "bytesWritten": written_total,
                "dryRun": False,
                "printer": target_info.to_dict(),
            }
        finally:
            if claimed:
                try:
                    usb_util.release_interface(target_dev, intf_num)
                except Exception:
                    pass
            try:
                usb_util.dispose_resources(target_dev)
            except Exception:
                pass


# ───────────────────────── TCP 9101 打印中继（替代已删 CUPS 队列） ─────────────────────────


def parse_status_queries(buf: bytes) -> tuple[list[tuple[str, int]], bool] | None:
    """与 src/server/devices/usb-relay.ts 的 statusQueriesOf 保持逐字节一致。"""
    queries: list[tuple[str, int]] = []
    i = 0
    n = len(buf)
    while i < n:
        b = buf[i]
        if b not in (0x10, 0x1B):
            return None
        if i + 2 >= n:
            rest = buf[i:]
            ok = (len(rest) < 2 or rest[1] == 0x04) if b == 0x10 else (len(rest) < 2 or rest[1] == 0x21)
            return (queries, True) if ok else None
        c = buf[i + 1]
        v = buf[i + 2]
        if b == 0x10 and c == 0x04 and 1 <= v <= 4:
            queries.append(("escpos", v))
        elif b == 0x1B and c == 0x21 and v == 0x3F:
            queries.append(("tspl", 0))
        else:
            return None
        i += 3
    return queries, False


def status_reply_byte(kind: str, code: int, ready: bool) -> int:
    if kind == "tspl":
        return 0x00 if ready else 0x02
    if code == 1:
        return 0x16 if ready else 0x1E
    if code == 2:
        return 0x12 if ready else 0x52
    return 0x12


def _normalize_ip(addr: str) -> str:
    return addr[7:] if addr.startswith("::ffff:") else addr


def _reset_socket(conn: socket.socket) -> None:
    try:
        conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    except Exception:
        pass
    try:
        conn.close()
    except Exception:
        pass


class TcpUsbRelayServer:
    """TCP 9101 打印中继：服务器直连模式发来的 ESC/POS 直接经 PyUSB bulk OUT 送打印机，无需 CUPS。"""

    def __init__(
        self,
        transport: PyUsbTransport,
        *,
        host: str = DEFAULT_HTTP_HOST,
        port: int = 9101,
        allow_ips: Sequence[str] = (),
        log_fn: Any = print,
    ) -> None:
        self.transport = transport
        self.host = host
        self.port = port
        self.allow_ips = {_normalize_ip(ip) for ip in allow_ips if ip.strip()}
        self.log = log_fn
        self._stop = threading.Event()
        self._sock: socket.socket | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> int:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.host, self.port))
        sock.listen(16)
        sock.settimeout(0.5)
        self._sock = sock
        self.port = int(sock.getsockname()[1])
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()
        return self.port

    def close(self) -> None:
        self._stop.set()
        if self._sock:
            try:
                self._sock.close()
            except Exception:
                pass
        if self._thread:
            self._thread.join(timeout=2.0)

    def _serve(self) -> None:
        assert self._sock is not None
        while not self._stop.is_set():
            try:
                conn, addr = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=self._handle, args=(conn, addr[0]), daemon=True).start()

    def _handle(self, conn: socket.socket, remote_raw: str) -> None:
        remote = _normalize_ip(remote_raw)
        if self.allow_ips and remote not in self.allow_ips:
            self.log(f"[relay] 拒绝 {remote}（不在允许 IP 名单）")
            _reset_socket(conn)
            return
        conn.settimeout(RELAY_CONN_TIMEOUT_SEC)
        buf = bytearray()
        answered = 0
        try:
            while True:
                chunk = conn.recv(65536)
                if not chunk:
                    break
                buf.extend(chunk)
                parsed = parse_status_queries(bytes(buf))
                if parsed is not None:
                    queries, _ = parsed
                    if len(queries) > answered:
                        fresh = queries[answered:]
                        answered = len(queries)
                        ready = bool(self.transport.status_summary().get("connected"))
                        reply = bytes(status_reply_byte(k, c, ready) for k, c in fresh)
                        conn.sendall(reply)
            data = bytes(buf)
            parsed = parse_status_queries(data)
            if parsed is not None:
                conn.close()
                return
            self.transport.send(data)
            self.log(f"[relay] {remote} → PyUSB 打印 {len(data)} 字节")
            try:
                conn.shutdown(socket.SHUT_WR)
            except Exception:
                pass
            conn.close()
        except Exception as exc:
            self.log(f"[relay] {remote} → 发送失败（{exc}），复位连接")
            _reset_socket(conn)


# ───────────────────────── 本机 HTTP 守护服务（供 Mac 浏览器 / PWA 直连） ─────────────────────────


def create_http_server(
    transport: PyUsbTransport,
    *,
    host: str = DEFAULT_HTTP_HOST,
    port: int = DEFAULT_HTTP_PORT,
    allow_origins: Sequence[str] = (),
    log_fn: Any = print,
) -> http.server.ThreadingHTTPServer:
    normalized_allows = [o for o in (normalize_origin(x) for x in allow_origins) if o]

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            pass

        def _check_access(self) -> tuple[bool, str | None]:
            srv_port = int(self.server.server_address[1])
            if not is_local_host_header(self.headers.get("Host"), srv_port):
                self._send_json(403, {"ok": False, "error": "只允许本机回环 Host 访问"}, None)
                return False, None
            origin = self.headers.get("Origin")
            if origin is None:
                return True, None
            allowed = origin_allowed(origin, normalized_allows)
            if allowed is None:
                self._send_json(403, {"ok": False, "error": f"拒绝未授权来源：{origin}"}, None)
                return False, None
            return True, allowed

        def _send_cors_origin(self, cors_origin: str | None) -> None:
            if not cors_origin:
                return
            safe = cors_origin.replace("\r", "").replace("\n", "")
            if safe and re.fullmatch(r"https?://[a-z0-9.\-\[\]:]+", safe):
                self.send_header("Access-Control-Allow-Origin", safe)
                self.send_header("Vary", "Origin")

        def _send_json(self, status: int, body: dict[str, Any], cors_origin: str | None) -> None:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self._send_cors_origin(cors_origin)
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()
            self.wfile.write(payload)

        def do_OPTIONS(self) -> None:
            ok, cors_origin = self._check_access()
            if not ok:
                return
            self.send_response(204)
            self._send_cors_origin(cors_origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            ok, cors_origin = self._check_access()
            if not ok:
                return
            path = urllib.parse.urlparse(self.path).path
            if path in ("/", "/health"):
                st = transport.status_summary()
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "service": SERVICE_NAME,
                        "version": SERVICE_VERSION,
                        "widthDots": RECEIPT_WIDTH_DOTS,
                        "adaptiveCut": True,
                        "cutCommand": "1D 56 42 00",
                        **st,
                    },
                    cors_origin,
                )
                return
            self._send_json(404, {"ok": False, "error": "未知接口"}, cors_origin)

        def _read_json(self, cors_origin: str | None) -> dict[str, Any] | None:
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._send_json(400, {"ok": False, "error": "无效的 Content-Length"}, cors_origin)
                return None
            if length <= 0 or length > MAX_HTTP_BODY_BYTES:
                self._send_json(413 if length > MAX_HTTP_BODY_BYTES else 400, {"ok": False, "error": "请求体为空或超过 8 MiB 上限"}, cors_origin)
                return None
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": f"JSON 解析失败：{exc}"}, cors_origin)
                return None
            if not isinstance(parsed, dict):
                self._send_json(400, {"ok": False, "error": "请求体必须为 JSON 对象"}, cors_origin)
                return None
            return parsed

        def do_POST(self) -> None:
            ok, cors_origin = self._check_access()
            if not ok:
                return
            path = urllib.parse.urlparse(self.path).path
            body = self._read_json(cors_origin)
            if body is None:
                return
            try:
                if path == "/print/raster":
                    res = self._handle_raster(body)
                elif path == "/print/text":
                    res = self._handle_text(body)
                elif path == "/print/raw":
                    res = self._handle_raw(body)
                elif path == "/print/test":
                    res = self._handle_test(body)
                else:
                    self._send_json(404, {"ok": False, "error": "未知接口"}, cors_origin)
                    return
                self._send_json(200, {"ok": True, **res}, cors_origin)
            except ValueError as exc:
                self._send_json(400, {"ok": False, "error": str(exc)}, cors_origin)
            except Exception as exc:
                log_fn(f"[http] 打印失败：{exc}")
                self._send_json(502, {"ok": False, "error": str(exc)}, cors_origin)

        def _handle_raster(self, body: dict[str, Any]) -> dict[str, Any]:
            slips_raw = body.get("slips")
            if slips_raw is None:
                slips_raw = [body]
            if not isinstance(slips_raw, list) or not (1 <= len(slips_raw) <= 20):
                raise ValueError("slips 必须为 1–20 张单据数组")
            copies = max(1, min(5, int(body.get("copies", 1))))
            cut = bool(body.get("cut", True))
            bottom_feed = max(0, min(120, int(body.get("bottomFeedDots", DEFAULT_BOTTOM_FEED_DOTS))))
            results: list[dict[str, Any]] = []
            for _ in range(copies):
                for item in slips_raw:
                    if not isinstance(item, dict):
                        raise ValueError("每张单据必须为对象")
                    width = int(item.get("width", RECEIPT_WIDTH_DOTS))
                    height = int(item.get("height", 0))
                    b64 = item.get("bitmapBase64")
                    if not isinstance(b64, str) or not b64:
                        raise ValueError("缺少 bitmapBase64")
                    mono = base64.b64decode(b64, validate=True)
                    escpos = encode_raster_escpos(
                        mono,
                        width=width,
                        height=height,
                        bottom_feed_dots=bottom_feed,
                        cut=cut,
                    )
                    pbm = mono_to_pbm(*pad_or_validate_mono(mono, width, height)) if transport.dry_run_dir else None
                    sent = transport.send(escpos, preview_pbm=pbm)
                    results.append({"width": RECEIPT_WIDTH_DOTS, "height": height, **sent})
            log_fn(f"[http] 已打印 {len(results)} 张 576 点宽位图小票")
            return {"printed": len(results), "jobs": results}

        def _handle_text(self, body: dict[str, Any]) -> dict[str, Any]:
            font_size = max(16, min(64, int(body.get("fontSize", 24))))
            cut = bool(body.get("cut", True))
            bottom_feed = max(0, min(120, int(body.get("bottomFeedDots", DEFAULT_BOTTOM_FEED_DOTS))))
            if isinstance(body.get("lines"), list):
                blocks = blocks_from_json_lines(body["lines"], default_size=font_size)
            elif isinstance(body.get("text"), str) and body["text"].strip():
                title = body.get("title")
                blocks = blocks_from_plain_text(body["text"], title=str(title) if title else None, font_size=font_size)
            else:
                raise ValueError("请提供 text 或 lines")
            mono, width, height = render_blocks_to_mono(blocks, width=RECEIPT_WIDTH_DOTS)
            escpos = encode_raster_escpos(mono, width=width, height=height, bottom_feed_dots=bottom_feed, cut=cut)
            pbm = mono_to_pbm(mono, width, height) if transport.dry_run_dir else None
            sent = transport.send(escpos, preview_pbm=pbm)
            log_fn(f"[http] 中文文本位图打印完成（{width}×{height} 点，{sent['bytesWritten']} 字节）")
            return {"width": width, "height": height, **sent}

        def _handle_raw(self, body: dict[str, Any]) -> dict[str, Any]:
            b64 = body.get("dataBase64")
            if not isinstance(b64, str) or not b64:
                raise ValueError("缺少 dataBase64")
            raw = base64.b64decode(b64, validate=True)
            if not raw:
                raise ValueError("ESC/POS 数据为空")
            sent = transport.send(raw)
            log_fn(f"[http] 原样 ESC/POS 发送完成（{sent['bytesWritten']} 字节）")
            return sent

        def _handle_test(self, body: dict[str, Any]) -> dict[str, Any]:
            kind = str(body.get("kind", "short"))
            if kind not in ("short", "long"):
                raise ValueError("kind 仅支持 short 或 long")
            blocks = build_test_receipt_blocks(kind)
            mono, width, height = render_blocks_to_mono(blocks, width=RECEIPT_WIDTH_DOTS)
            escpos = encode_raster_escpos(mono, width=width, height=height, bottom_feed_dots=DEFAULT_BOTTOM_FEED_DOTS, cut=True)
            pbm = mono_to_pbm(mono, width, height) if transport.dry_run_dir else None
            sent = transport.send(escpos, preview_pbm=pbm)
            log_fn(f"[http] 试打{kind}单完成（{width}×{height} 点，{sent['bytesWritten']} 字节）")
            return {"kind": kind, "width": width, "height": height, **sent}

    class ReusableServer(http.server.ThreadingHTTPServer):
        allow_reuse_address = True

    return ReusableServer((host, port), Handler)


# ───────────────────────── macOS LaunchAgent 开机自启 ─────────────────────────


def install_launch_agent(args: argparse.Namespace) -> Path:
    plist_dir = Path.home() / "Library" / "LaunchAgents"
    plist_dir.mkdir(parents=True, exist_ok=True)
    plist_path = plist_dir / f"{LAUNCH_AGENT_LABEL}.plist"
    script_path = str(Path(__file__).resolve())
    cmd = [sys.executable, script_path, "--port", str(args.port), "--vid", f"0x{parse_vid(args.vid):04X}"]
    serial = parse_serial_from_uri(args.uri or args.serial)
    if serial:
        cmd.extend(["--serial", serial])
    if args.allow_origin:
        cmd.extend(["--allow-origin", args.allow_origin])
    if args.relay_port:
        cmd.extend(["--relay-port", str(args.relay_port)])
        if args.relay_listen and args.relay_listen != DEFAULT_HTTP_HOST:
            cmd.extend(["--relay-listen", args.relay_listen])
    if args.allow_ip:
        cmd.extend(["--allow-ip", args.allow_ip])
    log_path = str(Path.home() / "Library" / "Logs" / f"{LAUNCH_AGENT_LABEL}.log")
    plist = {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": cmd,
        "RunAtLoad": True,
        "KeepAlive": True,
        "StandardOutPath": log_path,
        "StandardErrorPath": log_path,
    }
    plist_path.write_bytes(plistlib.dumps(plist))
    return plist_path


def uninstall_launch_agent() -> Path:
    plist_path = Path.home() / "Library" / "LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist"
    if plist_path.exists():
        plist_path.unlink()
    return plist_path


# ───────────────────────── CLI 入口 ─────────────────────────


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="柚子 yuzu · Mac 端 TM-T83III PyUSB 自适应切纸直连打印服务（不走 CUPS）",
    )
    p.add_argument("--vid", default="0x04B8", help="USB 厂商 VID（默认 0x04B8，不写死 PID）")
    p.add_argument("--serial", default="", help="可选：只连指定序列号的打印机")
    p.add_argument("--uri", default="", help="可选：从 USB URI 提取 serial（如 usb://EPSON/TM-T83III-S/C?serial=...）")
    p.add_argument("--port", type=int, default=DEFAULT_HTTP_PORT, help=f"本机 HTTP 服务端口（默认 {DEFAULT_HTTP_PORT}，仅监听 127.0.0.1）")
    p.add_argument("--allow-origin", default="", help="可选：限制允许访问的网页源（逗号隔开，如 https://sys.yuzusystem.xyz）")
    p.add_argument("--relay-port", type=int, default=0, help="可选：同时开启 TCP 打印中继端口（如 9101，替代已删 CUPS 队列给服务器直连）")
    p.add_argument("--relay-listen", default=DEFAULT_HTTP_HOST, help="TCP 中继监听网卡（默认 127.0.0.1；跨机直连请指定本机固定局域网 IP）")
    p.add_argument("--allow-ip", default="", help="可选：TCP 中继允许来源 IP（逗号隔开）")
    p.add_argument("--dry-run-dir", default="", help="离线验收模式：不连真机，把 ESC/POS .bin 与 .pbm 存到该目录")
    p.add_argument("--list", action="store_true", help="枚举匹配的 USB 打印机及 bulk OUT 端点后退出")
    p.add_argument("--test-short", action="store_true", help="立即打印一张 80mm 中文短单并自动半切")
    p.add_argument("--test-long", action="store_true", help="立即打印一张 80mm 超长中文单据（60 项不断开、末尾半切）")
    p.add_argument("--text", default="", help="把指定中文文本转为 576 点宽黑白位图并用 GS v 0 发送打印")
    p.add_argument("--text-file", default="", help="读取 UTF-8 文本文件转为 576 点宽黑白位图打印")
    p.add_argument("--title", default="", help="配合 --text / --text-file 使用的顶部黑底标题")
    p.add_argument("--font-size", type=int, default=24, help="文本渲染字号（像素，默认 24）")
    p.add_argument("--install-launchagent", action="store_true", help="写入 ~/Library/LaunchAgents 开机自启配置")
    p.add_argument("--uninstall-launchagent", action="store_true", help="移除开机自启配置")
    return p


def main(argv: Sequence[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    vid = parse_vid(args.vid)
    serial = parse_serial_from_uri(args.uri or args.serial)

    if args.install_launchagent:
        path = install_launch_agent(args)
        print(f"已写入 LaunchAgent：{path}")
        print(f"立即加载请运行：launchctl unload '{path}' 2>/dev/null; launchctl load -w '{path}'")
        return 0
    if args.uninstall_launchagent:
        path = uninstall_launch_agent()
        print(f"已移除 LaunchAgent：{path}")
        return 0

    transport = PyUsbTransport(vid=vid, serial=serial, dry_run_dir=args.dry_run_dir or None)

    if args.list:
        printers = transport.list_printers()
        print(json.dumps({"vid": f"0x{vid:04X}", "serialFilter": serial, "printers": [x.to_dict() for x in printers]}, ensure_ascii=False, indent=2))
        return 0 if printers else 1

    if args.test_short or args.test_long:
        kind = "long" if args.test_long else "short"
        blocks = build_test_receipt_blocks(kind)
        mono, width, height = render_blocks_to_mono(blocks, width=RECEIPT_WIDTH_DOTS)
        escpos = encode_raster_escpos(mono, width=width, height=height, bottom_feed_dots=DEFAULT_BOTTOM_FEED_DOTS, cut=True)
        pbm = mono_to_pbm(mono, width, height) if transport.dry_run_dir else None
        res = transport.send(escpos, preview_pbm=pbm)
        print(json.dumps({"ok": True, "kind": kind, "width": width, "height": height, **res}, ensure_ascii=False))
        return 0

    if args.text or args.text_file:
        content = Path(args.text_file).read_text(encoding="utf-8") if args.text_file else args.text.replace("\\n", "\n")
        blocks = blocks_from_plain_text(content, title=args.title or None, font_size=args.font_size)
        mono, width, height = render_blocks_to_mono(blocks, width=RECEIPT_WIDTH_DOTS)
        escpos = encode_raster_escpos(mono, width=width, height=height, bottom_feed_dots=DEFAULT_BOTTOM_FEED_DOTS, cut=True)
        pbm = mono_to_pbm(mono, width, height) if transport.dry_run_dir else None
        res = transport.send(escpos, preview_pbm=pbm)
        print(json.dumps({"ok": True, "width": width, "height": height, **res}, ensure_ascii=False))
        return 0

    allow_origins = [x.strip() for x in args.allow_origin.split(",") if x.strip()]
    relay: TcpUsbRelayServer | None = None
    if args.relay_port:
        allow_ips = [x.strip() for x in re.split(r"[,;\s]+", args.allow_ip) if x.strip()]
        relay = TcpUsbRelayServer(transport, host=args.relay_listen, port=args.relay_port, allow_ips=allow_ips)
        relay_port = relay.start()
        print(f"TCP 打印中继已监听 {args.relay_listen}:{relay_port} → PyUSB VID 0x{vid:04X}（替代 CUPS）")

    server = create_http_server(transport, host=DEFAULT_HTTP_HOST, port=args.port, allow_origins=allow_origins)
    st = transport.status_summary()
    print(f"柚子 Mac USB 自适应切纸小票服务已启动：http://{DEFAULT_HTTP_HOST}:{args.port}（VID 0x{vid:04X}，576 点宽 GS v 0 + GS V B 0）")
    if st.get("connected"):
        p = st["printer"]
        print(f"已发现打印机：{p.get('manufacturer', '')} {p.get('product', '')}（PID {p.get('pid')}，OUT {p.get('endpointOut')}，序列号 {p.get('serial') or '—'}）")
    else:
        print(f"提示：{st.get('error')}（插上打印机后下次打印会自动重连）")
    print("按 Ctrl+C 停止。")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if relay:
            relay.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
