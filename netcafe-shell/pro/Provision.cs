using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace Tangqi.Pro
{
    // 设备级 WMI Bridge 只接受 LocalSystem。此一次性服务只提交或撤销本机固定的顾客策略。
    sealed class Provision : ServiceBase
    {
        public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Policy.Folder);
        public static readonly string Xml = Path.Combine(Root, "Tangqi-Pro.xml");
        public static readonly string User = Path.Combine(Root, "guard.user");
        static readonly string Intent = Path.Combine(Root, "provision.intent");
        public static readonly string Result = Path.Combine(Root, "provision.result");
        readonly bool remove;

        public Provision(bool remove)
        {
            this.remove = remove;
            ServiceName = Policy.SetupService;
            CanStop = true;
            AutoLog = false;
        }

        static ManagementObject Device()
        {
            var scope = new ManagementScope(@"\\.\root\cimv2\mdm\dmmap");
            using (var query = new ManagementObjectSearcher(scope, new ObjectQuery("SELECT * FROM MDM_AssignedAccess")))
            using (var rows = query.Get())
            {
                return rows.Cast<ManagementObject>().Single();
            }
        }

        static string Configuration(ManagementObject device)
        {
            var value = Convert.ToString(device["Configuration"]).Trim();
            return value.StartsWith("<", StringComparison.Ordinal) ? value : WebUtility.HtmlDecode(value);
        }

        static Dictionary<string, string> Users()
        {
            using (var query = new ManagementObjectSearcher("SELECT Name,SID,FullName FROM Win32_UserAccount WHERE LocalAccount=True"))
            using (var users = query.Get())
            {
                return users.Cast<ManagementObject>().ToDictionary(u => (string)u["SID"],
                    u => Convert.ToString(u["FullName"]) == Policy.Display ? Policy.Display : (string)u["Name"]);
            }
        }

        static bool Account(string name)
        {
            return name == Policy.Display || Regex.IsMatch(name, @"^Kiosk(User)?\d*$", RegexOptions.IgnoreCase);
        }

        static bool ClearMatching(string expected)
        {
            using (var device = Device())
            {
                var current = Configuration(device);
                if (String.IsNullOrWhiteSpace(current)) return true;
                if (!Policy.Same(expected, current)) return false;
                device["Configuration"] = null;
                device.Put(new PutOptions { Type = PutType.UpdateOnly });
            }
            using (var check = Device()) return String.IsNullOrWhiteSpace(Configuration(check));
        }

        string Apply()
        {
            string expected = File.ReadAllText(Xml);
            if (!Policy.Same(expected, expected)) return "策略文件与安装版本不符";
            if (remove) return !File.Exists(Intent) || ClearMatching(expected) ? "OK" : "策略已变更，请由设备管理员核对，未删除其他策略";
            var before = Users();
            if (before.Values.Any(Account)) return "已有自助机账号，请先核对原终端策略";
            using (var device = Device())
            {
                if (!String.IsNullOrWhiteSpace(Configuration(device)) ||
                    !String.IsNullOrWhiteSpace(Convert.ToString(device["KioskModeApp"])) ||
                    !String.IsNullOrWhiteSpace(Convert.ToString(device["ShellLauncher"])))
                    return "已有设备管理策略，已停止安装";
                try
                {
                    File.WriteAllText(Intent, Policy.Id, Encoding.ASCII);
                    device["Configuration"] = WebUtility.HtmlEncode(expected);
                    device.Put(new PutOptions { Type = PutType.UpdateOnly });
                    for (int i = 0; i < 30; i++)
                    {
                        Thread.Sleep(1000);
                        using (var current = Device())
                        {
                            if (!Policy.Same(expected, Configuration(current))) continue;
                        }
                        var created = Users().Where(x => !before.ContainsKey(x.Key) && Account(x.Value)).ToArray();
                        if (created.Length != 1) continue;
                        var sid = new SecurityIdentifier(created[0].Key);
                        if (!sid.IsAccountSid() || !sid.Value.StartsWith("S-1-5-21-",StringComparison.Ordinal)) break;
                        File.WriteAllText(User, sid.Value, Encoding.ASCII);
                        return "OK";
                    }
                }
                catch (Exception) { /* 只清理能确认由本次写入的策略 */ }
            }
            return ClearMatching(expected) ? "系统未确认专用账号，已撤回本次策略。请核对系统更新和分配访问事件日志" :
                "系统未确认专用账号，策略已变化，请保留安装目录并核对";
        }

        protected override void OnStart(string[] args)
        {
            ThreadPool.QueueUserWorkItem(_ => {
                string status;
                try { status = Apply(); }
                catch (Exception e) { status = "请核对 Windows 分配访问组件和策略。错误码 " + e.HResult.ToString("X8"); }
                try { File.WriteAllText(Result, status, Encoding.UTF8); }
                finally { Stop(); }
            });
        }
    }
}
