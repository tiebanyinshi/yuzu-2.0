package com.tangqi.roompanel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 柚子云端 /api/room-terminal/* 领域模型（与 src/shared/room-terminal.ts 精确对齐）。
 */
public final class TerminalModels {

    private TerminalModels() {
    }

    public static final class PingInfo {
        public final String version;
        public final String commit;
        public final String instance;

        public PingInfo(String version, String commit, String instance) {
            this.version = version;
            this.commit = commit;
            this.instance = instance;
        }

        public static PingInfo fromJson(JSONObject o) {
            if (o == null) return new PingInfo("", "", "");
            return new PingInfo(
                    o.optString("version", ""),
                    o.optString("commit", ""),
                    o.optString("instance", "")
            );
        }
    }

    /**
     * GET /api/room-terminal/panel-device 与 /enroll /adopt 返回的免登配对状态
     * （与 src/shared/guest-massage-device.ts GuestMassageDeviceState 精确对齐）。
     */
    public static final class PanelDeviceState {
        public final String state; // "none" | "pending" | "bound" | "legacy" | "ended" | "account_off"
        public final String mode;
        public final String code;
        public final long expiresAtMs;
        public final long serverTimeMs;
        public final int staffId;
        public final String label;
        public final String reason;

        public PanelDeviceState(
                String state,
                String mode,
                String code,
                long expiresAtMs,
                long serverTimeMs,
                int staffId,
                String label,
                String reason) {
            this.state = state == null ? "none" : state;
            this.mode = mode == null ? "panel" : mode;
            this.code = code == null ? "" : code;
            this.expiresAtMs = expiresAtMs;
            this.serverTimeMs = serverTimeMs;
            this.staffId = staffId;
            this.label = label == null ? "" : label;
            this.reason = reason == null ? "" : reason;
        }

        public boolean isPending() {
            return "pending".equals(state);
        }

        public boolean isBound() {
            return "bound".equals(state);
        }

        public boolean isAccountOff() {
            return "account_off".equals(state);
        }

        public boolean isLegacy() {
            return "legacy".equals(state);
        }

        public static PanelDeviceState fromJson(JSONObject o) {
            if (o == null) return new PanelDeviceState("none", "panel", "", -1L, -1L, 0, "", "");
            return new PanelDeviceState(
                    o.optString("state", "none"),
                    o.optString("mode", "panel"),
                    o.optString("code", ""),
                    PanelLogic.parseIsoUtcMs(o.optString("expiresAt", "")),
                    PanelLogic.parseIsoUtcMs(o.optString("serverTime", "")),
                    o.optInt("staffId", 0),
                    o.optString("label", ""),
                    o.optString("reason", "")
            );
        }
    }

    public static final class TechLookup {
        public final int id;
        public final String techNo;
        public final String name;

        public TechLookup(int id, String techNo, String name) {
            this.id = id;
            this.techNo = techNo;
            this.name = name;
        }

        public static TechLookup fromJson(JSONObject o) {
            return new TechLookup(
                    o.optInt("id", 0),
                    o.optString("techNo", ""),
                    o.optString("name", "")
            );
        }
    }

    public static final class ExtendOption {
        public final String mode; // "single" | "double"
        public final int minutes;
        public final int unitPrice; // cents

        public ExtendOption(String mode, int minutes, int unitPrice) {
            this.mode = mode;
            this.minutes = minutes;
            this.unitPrice = unitPrice;
        }

        public String label() {
            return "double".equals(mode) ? "加双钟" : "加单钟";
        }
    }

    public static final class SessionInfo {
        public final int id;
        public final String sessionNo;
        public final int technicianId;
        public final String techNo;
        public final String techName;
        public final String tagHint;
        public final String itemName;
        public final String callType;
        public final int clocks;
        public final int minutes;
        public final String status; // "waiting" | "serving"
        public final long startedAtMs;
        public final long pausedAtMs;
        public final int pausedSeconds;
        public final long plannedEndMs;
        public final int unitPrice; // -1 if null
        public final int perClockMinutes;
        public final List<ExtendOption> extendOptions;

        public SessionInfo(
                int id,
                String sessionNo,
                int technicianId,
                String techNo,
                String techName,
                String tagHint,
                String itemName,
                String callType,
                int clocks,
                int minutes,
                String status,
                long startedAtMs,
                long pausedAtMs,
                int pausedSeconds,
                long plannedEndMs,
                int unitPrice,
                int perClockMinutes,
                List<ExtendOption> extendOptions) {
            this.id = id;
            this.sessionNo = sessionNo;
            this.technicianId = technicianId;
            this.techNo = techNo;
            this.techName = techName;
            this.tagHint = tagHint;
            this.itemName = itemName;
            this.callType = callType;
            this.clocks = clocks;
            this.minutes = minutes;
            this.status = status;
            this.startedAtMs = startedAtMs;
            this.pausedAtMs = pausedAtMs;
            this.pausedSeconds = pausedSeconds;
            this.plannedEndMs = plannedEndMs;
            this.unitPrice = unitPrice;
            this.perClockMinutes = perClockMinutes;
            this.extendOptions = extendOptions;
        }

        public boolean isServing() {
            return "serving".equals(status);
        }

        public boolean isPaused() {
            return pausedAtMs > 0L;
        }

        public String callTypeLabel() {
            if ("designated".equals(callType)) return "点钟";
            if ("call".equals(callType)) return "扩钟";
            return "轮钟";
        }

        public static SessionInfo fromJson(JSONObject o) {
            List<ExtendOption> opts = new ArrayList<ExtendOption>();
            JSONArray arr = o.optJSONArray("extendOptions");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    opts.add(new ExtendOption(
                            item.optString("mode", "single"),
                            item.optInt("minutes", 60),
                            item.optInt("unitPrice", 0)
                    ));
                }
            }
            int unitPrice = o.isNull("unitPrice") ? -1 : o.optInt("unitPrice", -1);
            int perMin = Math.max(1, o.optInt("perClockMinutes", 60));
            if (opts.isEmpty() && unitPrice > 0) {
                opts.add(new ExtendOption("single", perMin, unitPrice));
            }
            return new SessionInfo(
                    o.optInt("id", 0),
                    o.optString("sessionNo", ""),
                    o.optInt("technicianId", 0),
                    o.optString("techNo", ""),
                    o.optString("techName", ""),
                    o.optString("tagHint", ""),
                    o.optString("itemName", ""),
                    o.optString("callType", "rotation"),
                    o.optInt("clocks", 1),
                    o.optInt("minutes", perMin),
                    o.optString("status", "waiting"),
                    PanelLogic.parseIsoUtcMs(o.optString("startedAt", "")),
                    PanelLogic.parseIsoUtcMs(o.optString("pausedAt", "")),
                    o.optInt("pausedSeconds", 0),
                    PanelLogic.parseIsoUtcMs(o.optString("plannedEnd", "")),
                    unitPrice,
                    perMin,
                    opts
            );
        }
    }

    public static final class CallInfo {
        public final int id;
        public final String target;
        public final String note;
        public final String status; // "pending" | "acked" | "done" | "cancelled"
        public final long createdAtMs;
        public final String ackedByName;

        public CallInfo(int id, String target, String note, String status, long createdAtMs, String ackedByName) {
            this.id = id;
            this.target = target;
            this.note = note;
            this.status = status;
            this.createdAtMs = createdAtMs;
            this.ackedByName = ackedByName;
        }

        public boolean isPending() {
            return "pending".equals(status);
        }

        public boolean isResponded() {
            return "acked".equals(status) || "done".equals(status);
        }

        public boolean isOpen() {
            return isPending();
        }

        public String statusLabel() {
            if ("pending".equals(status)) return "等待康美响应";
            if ("acked".equals(status) || "done".equals(status)) {
                return (ackedByName != null && !ackedByName.isEmpty())
                        ? ("已由 " + ackedByName + " 响应")
                        : "康美已响应";
            }
            if ("cancelled".equals(status)) return "已取消";
            return status;
        }

        public static CallInfo fromJson(JSONObject o) {
            return new CallInfo(
                    o.optInt("id", 0),
                    o.optString("target", "service"),
                    o.optString("note", ""),
                    o.optString("status", "pending"),
                    PanelLogic.parseIsoUtcMs(o.optString("createdAt", "")),
                    o.isNull("ackedByName") ? "" : o.optString("ackedByName", "")
            );
        }
    }

    public static final class TerminalView {
        public final long serverTimeMs;
        public final boolean bound;
        public final boolean orderActive;
        public final int roomId;
        public final String roomCode;
        public final String roomLabel;
        public final String floorCode;
        public final List<SessionInfo> sessions;
        public final List<CallInfo> calls;

        public TerminalView(
                long serverTimeMs,
                boolean bound,
                boolean orderActive,
                int roomId,
                String roomCode,
                String roomLabel,
                String floorCode,
                List<SessionInfo> sessions,
                List<CallInfo> calls) {
            this.serverTimeMs = serverTimeMs;
            this.bound = bound;
            this.orderActive = orderActive;
            this.roomId = roomId;
            this.roomCode = roomCode;
            this.roomLabel = roomLabel;
            this.floorCode = floorCode;
            this.sessions = sessions;
            this.calls = calls;
        }

        public CallInfo pendingCall() {
            for (CallInfo c : calls) {
                if (c.isPending()) return c;
            }
            return null;
        }

        public List<CallInfo> orderCalls() {
            List<CallInfo> list = new ArrayList<CallInfo>();
            for (CallInfo c : calls) {
                if (c.isPending() || c.isResponded()) {
                    list.add(c);
                }
            }
            return list;
        }

        public CallInfo activeCall() {
            return pendingCall();
        }

        public static TerminalView fromJson(JSONObject o) {
            long serverMs = PanelLogic.parseIsoUtcMs(o.optString("serverTime", ""));
            JSONObject term = o.optJSONObject("terminal");
            JSONObject room = o.optJSONObject("room");
            boolean bound = term != null && room != null;
            boolean orderActive = o.optBoolean("orderActive", false);

            List<SessionInfo> sessions = new ArrayList<SessionInfo>();
            JSONArray sArr = o.optJSONArray("sessions");
            if (sArr != null) {
                for (int i = 0; i < sArr.length(); i++) {
                    JSONObject item = sArr.optJSONObject(i);
                    if (item != null) sessions.add(SessionInfo.fromJson(item));
                }
            }

            List<CallInfo> calls = new ArrayList<CallInfo>();
            JSONArray cArr = o.optJSONArray("calls");
            if (cArr != null) {
                for (int i = 0; i < cArr.length(); i++) {
                    JSONObject item = cArr.optJSONObject(i);
                    if (item != null) calls.add(CallInfo.fromJson(item));
                }
            }

            return new TerminalView(
                    serverMs,
                    bound,
                    orderActive,
                    room != null ? room.optInt("id", 0) : 0,
                    room != null ? room.optString("code", "") : "",
                    room != null ? room.optString("label", "") : "",
                    room != null ? room.optString("floorCode", "") : "",
                    sessions,
                    calls
            );
        }
    }

    public static final class BindRoom {
        public final int id;
        public final String code;
        public final String label;
        public final String floorCode;
        public final boolean taken;
        public final boolean takenOnline;

        public BindRoom(int id, String code, String label, String floorCode, boolean taken, boolean takenOnline) {
            this.id = id;
            this.code = code;
            this.label = label;
            this.floorCode = floorCode;
            this.taken = taken;
            this.takenOnline = takenOnline;
        }
    }

    public static final class BindType {
        public final String key;
        public final String label;
        public final List<BindRoom> rooms;

        public BindType(String key, String label, List<BindRoom> rooms) {
            this.key = key;
            this.label = label;
            this.rooms = rooms;
        }
    }

    public static final class BindOptions {
        public final String account;
        public final boolean canBind;
        public final String blocked;
        public final int bindSecondsLeft;
        public final List<BindType> types;

        public BindOptions(String account, boolean canBind, String blocked, int bindSecondsLeft, List<BindType> types) {
            this.account = account;
            this.canBind = canBind;
            this.blocked = blocked;
            this.bindSecondsLeft = bindSecondsLeft;
            this.types = types;
        }

        public static BindOptions fromJson(JSONObject o) {
            JSONObject dev = o.optJSONObject("device");
            String acc = dev != null ? dev.optString("account", "") : "";
            boolean canBind = dev != null && dev.optBoolean("canBind", false);
            String blocked = (dev != null && !dev.isNull("blocked")) ? dev.optString("blocked", "") : "";
            int secsLeft = (dev != null && !dev.isNull("bindSecondsLeft")) ? dev.optInt("bindSecondsLeft", 0) : 0;

            List<BindType> types = new ArrayList<BindType>();
            JSONArray tArr = o.optJSONArray("types");
            if (tArr != null) {
                for (int i = 0; i < tArr.length(); i++) {
                    JSONObject t = tArr.optJSONObject(i);
                    if (t == null) continue;
                    List<BindRoom> rooms = new ArrayList<BindRoom>();
                    JSONArray rArr = t.optJSONArray("rooms");
                    if (rArr != null) {
                        for (int j = 0; j < rArr.length(); j++) {
                            JSONObject r = rArr.optJSONObject(j);
                            if (r == null) continue;
                            JSONObject takenObj = r.optJSONObject("taken");
                            rooms.add(new BindRoom(
                                    r.optInt("id", 0),
                                    r.optString("code", ""),
                                    r.optString("label", ""),
                                    r.optString("floorCode", ""),
                                    takenObj != null,
                                    takenObj != null && takenObj.optBoolean("online", false)
                            ));
                        }
                    }
                    types.add(new BindType(t.optString("key", ""), t.optString("label", ""), rooms));
                }
            }
            return new BindOptions(acc, canBind, blocked, secsLeft, types);
        }
    }
}
