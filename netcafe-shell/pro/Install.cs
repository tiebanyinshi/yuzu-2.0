using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Reflection;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;

namespace Tangqi.Pro
{
    sealed class Install
    {
        readonly Action<string> show;
        readonly Stack<Action> undo = new Stack<Action>();
        const string title = "汤崎电竞机位 · Windows 专业版";
        const string VersionKey = @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        readonly string marker = Path.Combine(Provision.Root, "Tangqi-Pro.installed");

        Install(Action<string> show) { this.show = show; }

        static bool CheckSystem()
        {
            int build = Int32.Parse(Convert.ToString(Registry.GetValue(VersionKey,"CurrentBuildNumber","0")));
            int rev = Convert.ToInt32(Registry.GetValue(VersionKey,"UBR",0));
            if (!Environment.Is64BitProcess || !Policy.Supported(Convert.ToString(Registry.GetValue(VersionKey,"EditionID","")),build,rev))
                throw new IOException("需要 Windows 10 专业版 22H2 或已更新的 Windows 11 专业版 22H2 及以上，使用 x64 机位。");
            if (Convert.ToInt32(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System","EnableLUA",0))!=1)
                throw new IOException("分配访问要求开启用户账户控制（UAC）。");
            if (Convert.ToString(Registry.GetValue(VersionKey+@"\Winlogon","AutoAdminLogon","0"))=="1")
                throw new IOException("已有其他自动登录配置，请先由设备管理员核对。");
            return build>=22621;
        }

        static bool Exists(string service)
        {
            using(var k=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+service)) return k!=null;
        }

        static void SC(string verb, string name, string options="")
        {
            var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"sc.exe"),verb+" "+name+" "+options) {
                UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Environment.SystemDirectory };
            using (var p = Process.Start(info))
            {
                p.WaitForExit();
                if (p.ExitCode!=0) throw new IOException("Windows 服务操作失败，错误码 "+p.ExitCode);
            }
        }

        static void Create(string name,string file,string operation,string start)
        {
            SC("create",name,"binPath= \"\\\""+file+"\\\""+operation+"\" start= "+start);
        }

        static void Configure(bool remove)
        {
            Files.VerifyInstalled();
            if (Exists(Policy.SetupService)) throw new IOException("已有配置任务，请核对上一次安装结果。");
            File.Delete(Provision.Result);
            Create(Policy.SetupService,Files.Helper,remove ? " --remove" : " --apply","demand");
            try
            {
                using (var controller = new ServiceController(Policy.SetupService))
                {
                    controller.Start();
                    controller.WaitForStatus(ServiceControllerStatus.Stopped,TimeSpan.FromSeconds(120));
                }
            }
            finally { SC("delete",Policy.SetupService); }
            if (!File.Exists(Provision.Result)) throw new IOException("配置未完成，请检查系统分配访问组件。");
            var result = File.ReadAllText(Provision.Result);
            if (result!="OK") throw new IOException(result);
        }

        static void Shortcut(string path, string program, string args, bool remove)
        {
            if (remove && !File.Exists(path)) return;
            if (!remove && File.Exists(path)) throw new IOException("已存在同名快捷方式，请先核对 "+Path.GetFileName(path));
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=shell.CreateShortcut(path);
            if (remove)
            {
                if (String.Equals((string)link.TargetPath,program,StringComparison.OrdinalIgnoreCase) && link.Arguments==args)
                    File.Delete(path);
                return;
            }
            link.TargetPath=program;
            link.Arguments=args;
            link.WorkingDirectory=Path.GetDirectoryName(program);
            string icon=args=="--library" ? "TangqiLibrary.ico" : "TangqiBrowser.ico";
            link.IconLocation=Path.Combine(Provision.Root,icon)+",0";
            link.Save();
        }

        void Links(string browser,bool remove)
        {
            var folders = new List<Environment.SpecialFolder>{Environment.SpecialFolder.CommonPrograms};
            // 兼容旧包恢复。新版不向员工桌面写入图标。
            if (remove && !File.Exists(Path.Combine(Provision.Root,"TangqiMoon.bmp")))
                folders.Add(Environment.SpecialFolder.CommonDesktopDirectory);
            foreach (var folder in folders)
            {
                foreach (var app in new[]{Policy.Library, Policy.Browser})
                {
                    string path=Path.Combine(Environment.GetFolderPath(folder),app+".lnk");
                    string program=app==Policy.Library ? Files.Client : browser;
                    string args=app==Policy.Library ? "--library" : "";
                    Shortcut(path,program,args,remove);
                    if (!remove) undo.Push(()=>Shortcut(path,program,args,true));
                }
            }
        }

        static void FirstPair()
        {
            if (File.Exists(Files.Station)) return;
            MessageBox.Show("新机需先配对。导入管理员保管的场地文件，选择主网卡和游戏目录，保存并关闭配置窗口。",title);
            using (var p=Process.Start(new ProcessStartInfo(Files.Client,"--setup"){UseShellExecute=false,WorkingDirectory=Provision.Root})) p.WaitForExit();
            if (!File.Exists(Files.Station)) throw new IOException("尚未保存机位配对。");
            MessageBox.Show("即将打开预览。请在演示服「机位电脑与游戏库」绑定这台电脑，看到正确台号后关闭预览。请暂时不要开台。",title);
            using (var p=Process.Start(new ProcessStartInfo(Files.Client,"--preview"){UseShellExecute=false,WorkingDirectory=Provision.Root})) p.WaitForExit();
        }

        public string Run(bool remove)
        {
            if (Process.GetProcessesByName("TangqiSeat").Length>0) throw new IOException("请先关闭预览、配置工具与游戏库。");
            if (remove)
            {
                show("核对本机策略并恢复原登录方式");
                Files.VerifyInstalled();
                if (!File.Exists(marker)) throw new IOException("未找到本机安装记录。");
                bool installed=Exists(Policy.Service);
                if (installed)
                {
                    var command=Convert.ToString(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\"+Policy.Service,"ImagePath",""));
                    if (!String.Equals(command,"\""+Files.Guard+"\"",StringComparison.OrdinalIgnoreCase))
                        throw new IOException("服务路径已变更，保留原服务。");
                    if (Files.Check(true)==null && MessageBox.Show(
                        "无法在线核对台位。请先在前台确认下机并保存进度。确定要离线移除本机服务吗？卸载不会停止计费。",title,
                        MessageBoxButtons.YesNo, MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
                        throw new IOException("保留原安装。");
                }
                Configure(true);
                if (installed)
                {
                    using (var service = new ServiceController(Policy.Service))
                    {
                        if (service.Status!=ServiceControllerStatus.Stopped) {
                            service.Stop();
                            service.WaitForStatus(ServiceControllerStatus.Stopped,TimeSpan.FromSeconds(25));
                        }
                    }
                    SC("delete",Policy.Service);
                }
                Links(File.ReadAllText(marker),true);
                Backup();
                return "专用策略与服务已移除，配对保留。请重启并核对原 Windows 桌面。";
            }

            show("检查 Windows 版本和原机位服务");
            bool win11=CheckSystem();
            if (Exists(Policy.Service) || Exists(Policy.SetupService)) throw new IOException("已有机位服务，请先用原版本卸载。已有配对可以保留。");
            List<string> apps;
            string browser=Files.Browser(out apps);
            show("正在安装汤崎机位和游戏库");
            Files.PrepareFolder();
            Files.Extract(()=>undo.Push(Backup));
            FirstPair();
            show("核对演示服、主网卡与空闲台位");
            Files.ProtectPairing();
            var plan=Files.Check();
            int count=Files.SavePlan(plan,win11,apps);
            Links(browser,false);
            File.WriteAllText(marker,browser);
            show("为 "+plan.spaceCode+" 配置专用账号和汤崎锁屏");
            Create(Policy.Service,Files.Guard,"","auto");
            undo.Push(()=>SC("delete",Policy.Service));
            // 策略开始写入之后，任何未知结果都保留恢复路径，禁止盲删服务或其他策略。
            undo.Clear();
            Configure(false);
            if (!File.Exists(Provision.User)) throw new IOException("未确认专用用户。请重新打开安装包执行恢复。");
            using (var service=new ServiceController(Policy.Service))
            {
                service.Start();
                service.WaitForStatus(ServiceControllerStatus.Running,TimeSpan.FromSeconds(25));
            }
            return "机位 "+plan.spaceCode+" 已安装，允许 "+count+" 个本机已登记游戏。请保存工作并重启。看到汤崎锁屏、看板在线且锁定后，直接在前台开台。";
        }

        static void Backup()
        {
            Directory.Move(Provision.Root,Provision.Root+".previous-"+Guid.NewGuid().ToString("N").Substring(0,8));
        }

        void Rollback()
        {
            while (undo.Count>0) { try { undo.Pop()(); } catch (Exception) { show("请保留安装目录并核对服务"); } }
        }

        [STAThread]
        static int Main(string[] args)
        {
            if (WindowsIdentity.GetCurrent().IsSystem)
            {
                if (args.Length!=1 || (args[0]!="--apply" && args[0]!="--remove") ||
                    !String.Equals(Assembly.GetExecutingAssembly().Location,Files.Helper,StringComparison.OrdinalIgnoreCase)) return 2;
                ServiceBase.Run(new Provision(args[0]=="--remove"));
                return 0;
            }
            if (args.Length!=0 || !new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)) return 2;
            if (Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip")==null) return 2;
            Application.EnableVisualStyles();
            using (var mutex = new Mutex(false,@"Global\TangqiProSetup"))
            {
                if (!mutex.WaitOne(0)) { MessageBox.Show("已有安装任务正在进行。",title); return 1; }
                try { return Show(); } finally { mutex.ReleaseMutex(); }
            }
        }

        static int Show()
        {
            bool remove=File.Exists(Path.Combine(Provision.Root,"Tangqi-Pro.installed"));
            int code=1;
            using(var window=new Form {
                Text=title,ClientSize=new Size(558,300),BackColor=Color.FromArgb(248,245,238),
                ForeColor=Color.FromArgb(22,47,56),FormBorderStyle=FormBorderStyle.FixedDialog,
                MaximizeBox=false,StartPosition=FormStartPosition.CenterScreen,Font=new Font("Microsoft YaHei UI",10),
                AutoScaleMode=AutoScaleMode.Dpi})
            {
                var heading=new Label {Left=29,Top=23,Width=495,Height=42,Text=remove?"恢复原 Windows 登录方式":"汤崎  /  电竞休闲区",Font=new Font("Microsoft YaHei UI",18,FontStyle.Bold)};
                var note=new Label {Left=32,Top=83,Width=488,Height=115,Text=remove?
                    "请先下机、退出游戏并保存进度。移除本机专用策略、服务与快捷方式，保留配对及程序备份。":
                    "仅用于演示服专用机位。将配置 Windows 专用标准账号、自动登录、允许的应用和机位服务。请先确认有独立员工管理员和可恢复的系统备份。\r\n\r\n已配对的电脑沿用原配置。"};
                var action=new Button{Left=338,Top=219,Width=183,Height=48,FlatStyle=FlatStyle.Flat,BackColor=window.ForeColor,ForeColor=window.BackColor,Text=remove?"卸载并恢复":"安装并配置"};
                var label=new Label{Left=32,Top=232,Width=300,Height=30,Text="Windows 专业版   ·   x64   ·   0.6.1"};
                window.Controls.AddRange(new Control[]{heading,note,action,label});
                bool working=false,finished=false;
                window.FormClosing+=(sender,e)=>{if(working)e.Cancel=true;};
                action.Click+=(sender,e)=>{
                    if (finished) {window.Close(); return;}
                    action.Enabled=false;
                    action.Text="处理中…";
                    working=true;
                    var worker=new BackgroundWorker { WorkerReportsProgress=true };
                    worker.ProgressChanged+=(s,x)=>note.Text=(string)x.UserState;
                    worker.DoWork+=(s,x)=>{
                        var job=new Install(t=>worker.ReportProgress(0,t));
                        try {x.Result=job.Run(remove);}
                        catch(Exception) {job.Rollback();throw;}
                    };
                    worker.RunWorkerCompleted+=(s,x)=>{
                        working=false;finished=true;
                        action.Enabled=true;action.Text="关闭";
                        heading.Text=x.Error==null?(remove?"已移除":"重启后即可联测"):"未完成，请核对";
                        if (x.Error==null) {code=0;note.Text=(string)x.Result;}
                        else {
                            note.Text=x.Error is IOException ? x.Error.Message : "系统错误 "+x.Error.HResult.ToString("X8")+"，请检查本机权限和终端策略。";
                            if (!remove && File.Exists(Path.Combine(Provision.Root,"Tangqi-Pro.installed"))) note.Text+="\r\n请重新打开本安装包执行卸载恢复，核对后再重试。";
                        }
                    };
                    worker.RunWorkerAsync();
                };
                window.ShowDialog();
            }
            return code;
        }
    }
}
