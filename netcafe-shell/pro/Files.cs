using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace Tangqi.Pro
{
    static class Files
    {
        static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "TangqiSeat");
        public static readonly string Station = Path.Combine(Data,"station.local.json");
        public static readonly string Client = Path.Combine(Provision.Root,"TangqiSeat.exe");
        public static readonly string Guard = Path.Combine(Provision.Root,"TangqiSeatGuard.exe");
        public static readonly string Helper = Path.Combine(Provision.Root,"TangqiMaintenance.exe");
        static readonly string[] Trusted = { "S-1-5-18", "S-1-5-32-544",
            "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", WindowsIdentity.GetCurrent().User.Value };
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, [Out] uint[] data);

        static FileSystemSecurity Inspect(string path, bool writes)
        {
            var attr = File.GetAttributes(path);
            if ((attr & FileAttributes.ReparsePoint)!=0) throw new IOException("请使用本地真实文件夹，不能使用链接。");
            bool dir = (attr & FileAttributes.Directory)!=0;
            FileSystemSecurity acl = dir ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
            if (!Trusted.Contains(acl.GetOwner(typeof(SecurityIdentifier)).Value)) throw new IOException("请由管理员核对文件所有者后重试。");
            if (writes)
            {
                var mask = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
                    FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
                foreach (FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))
                    if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & mask)!=0 &&
                        (rule.PropagationFlags & PropagationFlags.InheritOnly)==0 && !Trusted.Contains(rule.IdentityReference.Value))
                        throw new IOException("请先限制普通用户对程序目录的写入权限。");
            }
            return acl;
        }

        static void Restrict(FileSystemSecurity acl, bool directory)
        {
            acl.SetAccessRuleProtection(true,false);
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true,false,typeof(SecurityIdentifier)))
                acl.PurgeAccessRules(rule.IdentityReference);
            foreach (string id in Trusted.Take(2))
            {
                var sid = new SecurityIdentifier(id);
                if (directory) ((DirectorySecurity)acl).AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
                else ((FileSecurity)acl).AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,AccessControlType.Allow));
            }
        }

        public static void PrepareFolder()
        {
            if (!Directory.Exists(Data)) Directory.CreateDirectory(Data);
            var dir = (DirectorySecurity)Inspect(Data,false);
            if (File.Exists(Station)) return;
            Restrict(dir,true);
            Directory.SetAccessControl(Data,dir);
            Inspect(Data,true);
        }

        public static void ProtectPairing()
        {
            var dir = (DirectorySecurity)Inspect(Data,false);
            var file = (FileSecurity)Inspect(Station,false);
            // 硬链接不能用来借装机改动其他文件权限。
            using (var stream = new FileStream(Station,FileMode.Open,FileAccess.Read,FileShare.Read))
            {
                uint[] data = new uint[13];
                if (stream.Length > 65536 || !GetFileInformationByHandle(stream.SafeFileHandle,data) || data[10]!=1)
                    throw new IOException("请核对机位配置文件，不能使用硬链接。");
                Restrict(dir,true);
                Restrict(file,false);
                Directory.SetAccessControl(Data,dir);
                File.SetAccessControl(Station,file);
            }
            Inspect(Data,true);
            Inspect(Station,true);
        }

        public static void Extract(Action created)
        {
            if (Directory.Exists(Provision.Root) || File.Exists(Provision.Root))
                throw new IOException("安装目录已存在。请先核对旧版服务并卸载，保留原配对。");
            Directory.CreateDirectory(Provision.Root);
            Inspect(Provision.Root,true);
            created();
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (var zip = new ZipArchive(stream,ZipArchiveMode.Read))
            {
                foreach (var entry in zip.Entries)
                {
                    if (entry.FullName.EndsWith("/",StringComparison.Ordinal)) continue;
                    if (!Policy.SafeEntry(entry.FullName)) throw new IOException("安装文件名无效。");
                    string path = Path.GetFullPath(Path.Combine(Provision.Root,entry.FullName));
                    if (!path.StartsWith(Provision.Root+"\\",StringComparison.OrdinalIgnoreCase)) throw new IOException("文件超出安装目录。");
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var input = entry.Open())
                    using (var output = new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) input.CopyTo(output);
                }
            }
            foreach (var path in new[]{Guard,Client,Helper}) Inspect(path,true);
            foreach (var name in new[]{"TangqiMoon.bmp","TangqiLibrary.ico","TangqiBrowser.ico"})
                Inspect(Path.Combine(Provision.Root,name),true);
        }

        public static void VerifyInstalled()
        {
            Inspect(Provision.Root,true);
            Inspect(Helper,true);
            Inspect(Guard,true);
            Inspect(Provision.Xml,true);
        }

        public sealed class Desktop
        {
            public string origin {get;set;}
            public string instance {get;set;}
            public string mac {get;set;}
            public string gamesRoot {get;set;}
        }
        public sealed class Plan
        {
            public Desktop desktop {get;set;}
            public string[] executables {get;set;}
            public string spaceCode {get;set;}
        }
        public static Plan Check(bool recovery=false)
        {
            var info = new ProcessStartInfo(Guard,"--check-pro") { WorkingDirectory=Provision.Root, UseShellExecute=false,
                RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8,CreateNoWindow=true };
            using (var test = Process.Start(info))
            {
                string raw = test.StandardOutput.ReadToEnd();
                test.WaitForExit();
                if (test.ExitCode==5) throw new IOException("机位未绑定、正在使用或交接中，请先在前台核对并结束计时。");
                if (recovery && test.ExitCode!=0) return null;
                if (test.ExitCode==3) throw new IOException("请检查演示服配对文件、本机名称与主网卡。");
                if (test.ExitCode!=0) throw new IOException("无法确认空闲台位。请检查网络、演示服版本、配对和计时状态。");
                Plan plan = Json.Deserialize<Plan>(raw);
                if (plan == null || plan.desktop==null || plan.desktop.instance!="demo" || plan.executables==null ||
                    String.IsNullOrWhiteSpace(plan.spaceCode) || !Regex.IsMatch(plan.desktop.gamesRoot,@"^[A-Za-z]:\\[^:%*?]+$"))
                    throw new IOException("预检信息无效。");
                return plan;
            }
        }

        public static string Browser(out List<string> allowed)
        {
            allowed = new List<string>();
            foreach (string folder in new[]{ Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                                             Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) })
                foreach (string app in new[]{@"Microsoft\Edge\Application\msedge.exe",@"Microsoft\Edge\Application\msedge_proxy.exe",
                                             @"Google\Chrome\Application\chrome.exe"})
                {
                    string path = Path.Combine(folder,app);
                    if (File.Exists(path)) allowed.Add(path);
                }
            var browser = allowed.FirstOrDefault(s=>!s.EndsWith("proxy.exe",StringComparison.OrdinalIgnoreCase));
            if (browser==null) throw new IOException("请先为所有用户安装 Edge 或 Chrome。");
            return browser;
        }

        public static int SavePlan(Plan plan, bool win11, List<string> allowed)
        {
            var root = Path.GetFullPath(plan.desktop.gamesRoot).TrimEnd('\\');
            if (root.Length < 4 || new DriveInfo(Path.GetPathRoot(root)).DriveType == DriveType.Network || !String.Equals(root,plan.desktop.gamesRoot.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选择独立的本机游戏文件夹。");
            int count=0;
            foreach (var rel in plan.executables.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (!Policy.GameName(rel)) continue;
                string path = Path.GetFullPath(Path.Combine(root,rel));
                if (!path.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase) || !File.Exists(path)) continue;
                try
                {
                    for (var p=path; p!=null && p.Length>=root.Length; p=Path.GetDirectoryName(p)) Inspect(p,true);
                    allowed.Add(path);
                    count++;
                }
                catch (UnauthorizedAccessException) { }
                catch (IOException) { }
            }
            File.WriteAllText(Path.Combine(Provision.Root,"desktop.json"),Json.Serialize(plan.desktop),new UTF8Encoding(false));
            File.WriteAllText(Provision.Xml,Policy.Create(win11,allowed),new UTF8Encoding(false));
            return count;
        }
    }
}
