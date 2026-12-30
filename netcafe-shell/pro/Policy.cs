using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Tangqi.Pro
{
    // 只生成分配访问的多应用配置。Windows 创建并管理标准账号，员工账号不绑定此策略。
    public static class Policy
    {
        public const string Id = "{C21A9BD1-6BB0-451B-B1CC-92A2C7E8F63D}";
        public const string Display = "汤崎电竞机位";
        public const string Folder = "TangqiSeatPro";
        public const string Service = "TangqiSeatGuard";
        public const string SetupService = "TangqiProProvisioning";
        public const string Library = "汤崎游戏库";
        public const string Browser = "汤崎浏览器";
        public static bool Supported(string edition, int build, int revision)
        {
            if (!Regex.IsMatch(edition, @"^Professional(N|EducationN?|WorkstationN?)?$")) return false;
            return build == 19045 || build > 22621 || (build == 22621 && revision >= 1778);
        }

        public static bool GameName(string name)
        {
            if (String.IsNullOrWhiteSpace(name) || name.Length > 240 || !name.Contains("/") ||
                !name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return false;
            var parts = name.Split('/');
            foreach (var part in parts)
            {
                if (!Regex.IsMatch(part, @"^[\p{L}\p{N}()_+& .-]+$") || part.Trim(' ', '.') != part ||
                    Regex.IsMatch(part, @"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase)) return false;
            }
            return !Regex.IsMatch(parts.Last(), @"^(cmd|powershell|pwsh|wscript|cscript|rundll32|mshta|regsvr32|explorer|conhost|taskkill|shutdown|reg|msiexec|control)\.exe$", RegexOptions.IgnoreCase);
        }

        public static bool SafeEntry(string path)
        {
            return !String.IsNullOrEmpty(path) && !path.Contains("\\") && path.Split('/').All(part =>
                part.Length > 0 && part.TrimEnd(' ', '.') == part &&
                !Regex.IsMatch(part, @"[<>:""\\|?*\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase));
        }

        public static bool Same(string saved, string actual)
        {
            if (String.IsNullOrWhiteSpace(actual)) return false;
            var config = XElement.Parse(saved);
            return config.Descendants().Any(x => x.Name.LocalName == "Profile" && (string)x.Attribute("Id") == Id)
                && XNode.DeepEquals(config, XElement.Parse(actual));
        }

        public static string Create(bool win11, IEnumerable<string> additional)
        {
            XNamespace a = "http://schemas.microsoft.com/AssignedAccess/2017/config";
            XNamespace rs = "http://schemas.microsoft.com/AssignedAccess/201810/config";
            XNamespace v5 = "http://schemas.microsoft.com/AssignedAccess/2022/config";
            var guard = @"%ProgramFiles%\TangqiSeatPro\TangqiSeatGuard.exe";
            var apps = new XElement(a + "AllowedApps", new XElement(a + "App",
                new XAttribute("DesktopAppPath", guard), new XAttribute(rs + "AutoLaunch", true),
                new XAttribute(rs + "AutoLaunchArguments", "--shell")));
            var list = new[] { @"%windir%\explorer.exe", @"%ProgramFiles%\TangqiSeatPro\TangqiSeat.exe" };
            foreach (var exe in list.Concat(additional).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (String.IsNullOrWhiteSpace(exe) || exe.IndexOfAny(new[] { '*', '?', '"', '\r', '\n' }) >= 0 ||
                    !exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("程序路径无效");
                if (!String.Equals(exe, guard, StringComparison.OrdinalIgnoreCase))
                    apps.Add(new XElement(a + "App", new XAttribute("DesktopAppPath", exe)));
            }
            XNamespace layout = "http://schemas.microsoft.com/Start/2014/LayoutModification";
            XNamespace full = "http://schemas.microsoft.com/Start/2014/FullDefaultLayout";
            var profile = new XElement(a + "Profile", new XAttribute("Id", Id),
                new XElement(a + "AllAppsList", apps),
                new XElement(rs + "FileExplorerNamespaceRestrictions", new XElement(rs + "AllowedNamespace", new XAttribute("Name", "Downloads"))));
            string start = @"%ALLUSERSPROFILE%\Microsoft\Windows\Start Menu\Programs\";
            var links = new[] { start + Library + ".lnk", start + Browser + ".lnk" };
            if (win11)
            {
                string pins = String.Join(",", links.Select(p => "{\"desktopAppLink\":\"" + p.Replace("\\", "\\\\") + "\"}"));
                profile.Add(new XElement(v5 + "StartPins", new XCData("{\"pinnedList\":[" + pins + "]}")));
            }
            else
            {
                XNamespace tile = "http://schemas.microsoft.com/Start/2014/StartLayout";
                var group = new XElement(tile + "Group", new XAttribute("Name", "汤崎"));
                for (int i = 0; i < links.Length; i++)
                    group.Add(new XElement(tile + "DesktopApplicationTile", new XAttribute("Size","2x2"),
                        new XAttribute("Column", i*2), new XAttribute("Row", 0), new XAttribute("DesktopApplicationLinkPath", links[i])));
                var tiles = new XElement(layout + "LayoutModificationTemplate", new XAttribute("Version",1),
                    new XAttribute(XNamespace.Xmlns+"start",tile),new XAttribute(XNamespace.Xmlns+"defaultlayout",full),
                    new XElement(layout+"LayoutOptions",new XAttribute("StartTileGroupCellWidth",6)),
                    new XElement(layout+"DefaultLayoutOverride",new XElement(layout+"StartLayoutCollection",
                    new XElement(full+"StartLayout",new XAttribute("GroupCellWidth",6),group))));
                profile.Add(new XElement(a + "StartLayout", new XCData(tiles.ToString(SaveOptions.DisableFormatting))));
            }
            profile.Add(new XElement(a + "Taskbar", new XAttribute("ShowTaskbar", true)));
            // 分配访问会隐藏普通桌面图标。两个版本都有开始菜单，Windows 11 还支持任务栏布局。
            if (win11)
            {
                XNamespace bar = "http://schemas.microsoft.com/Start/2014/TaskbarLayout";
                var pinned = new XElement(bar + "TaskbarPinList", links.Select(p =>
                    new XElement(bar + "DesktopApp", new XAttribute("DesktopApplicationLinkPath", p))));
                var taskbar = new XElement(layout + "LayoutModificationTemplate", new XAttribute("Version",1),
                    new XAttribute(XNamespace.Xmlns + "defaultlayout", full), new XAttribute(XNamespace.Xmlns + "taskbar", bar),
                    new XElement(layout + "CustomTaskbarLayoutCollection", new XElement(full + "TaskbarLayout", pinned)));
                profile.Add(new XElement(v5 + "TaskbarLayout", new XCData(taskbar.ToString(SaveOptions.DisableFormatting))));
            }
            return new XElement(a + "AssignedAccessConfiguration", new XAttribute(XNamespace.Xmlns+"rs5",rs),
                win11 ? new XAttribute(XNamespace.Xmlns+"v5",v5) : null,
                new XElement(a + "Profiles", profile),
                new XElement(a + "Configs", new XElement(a + "Config",
                    new XElement(a + "AutoLogonAccount", new XAttribute(rs + "DisplayName", Display)),
                    new XElement(a + "DefaultProfile", new XAttribute("Id", Id))))).ToString(SaveOptions.DisableFormatting);
        }
    }
}
