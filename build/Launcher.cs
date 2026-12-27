using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("学不通")]
[assembly: AssemblyProduct("学不通")]
[assembly: AssemblyVersion("2.6.3.0")]
[assembly: AssemblyFileVersion("2.6.3.0")]
internal static class Launcher
{
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
    // The Electron main window also listens when hidden in the notification area.
    private const uint ActivateMain=0x8058; // WM_APP + 0x58, see global.listener.js
    private delegate bool WindowCallback(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out int processId);
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int length);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    private static string ImagePath(int processId)
    {
        IntPtr handle=OpenProcess(0x1000,false,processId);
        if(handle==IntPtr.Zero)return null;
        try { int size=32768;StringBuilder name=new StringBuilder(size);return QueryFullProcessImageName(handle,0,name,ref size)?name.ToString():null; }
        finally { CloseHandle(handle); }
    }
    private static bool FocusExisting(string root, bool waitingForFirstShow)
    {
        // MainWindowHandle excludes hidden windows and can return an auxiliary panel.
        string expected=Path.Combine(root,"ocs-lab","XueBuTong.exe");
        var text=new StringBuilder(64);
        IntPtr main=IntPtr.Zero;
        int pid=0;
        // Prefer the handle registered by the primary Electron window. Never
        // trust a persisted handle without checking the PID, class and image.
        try {
            string[] fields=File.ReadAllText(Path.Combine(root,"evidence","main-window.txt")).Trim().Split(' ');
            long handleValue;int owner;
            if(fields.Length==2 && Int32.TryParse(fields[0],out owner) && Int64.TryParse(fields[1],out handleValue)){
                IntPtr candidate=new IntPtr(handleValue);
                GetWindowThreadProcessId(candidate,out pid);
                if(owner>0 && pid==owner && GetClassName(candidate,text,text.Capacity)>0 && text.ToString()=="Chrome_WidgetWin_1"
                    && String.Equals(ImagePath(pid),expected,StringComparison.OrdinalIgnoreCase))main=candidate;
            }
        }catch(IOException){}catch(UnauthorizedAccessException){}
        if(main==IntPtr.Zero)EnumWindows(delegate(IntPtr handle, IntPtr data) {
            if(GetWindowText(handle,text,text.Capacity)==0)return true;
            string title=text.ToString();
            if(title!="学不通" && !title.StartsWith("学不通 - ",StringComparison.Ordinal))return true;
            if(GetClassName(handle,text,text.Capacity)==0 || text.ToString()!="Chrome_WidgetWin_1")return true;
            GetWindowThreadProcessId(handle,out pid);
            if(!String.Equals(ImagePath(pid),expected,StringComparison.OrdinalIgnoreCase))return true;
            main=handle;
            return false;
        },IntPtr.Zero);
        if(main==IntPtr.Zero)return false;
        if(waitingForFirstShow){
            if(!IsWindowVisible(main))return false;
        }else{
            // Transfer the shortcut's foreground permission before asking the owner
            // to restore. Electron must see the show event to resume UI updates.
            AllowSetForegroundWindow(pid);
            if(!PostMessage(main,ActivateMain,IntPtr.Zero,IntPtr.Zero))return false;
            for(int attempt=0;attempt<40 && (!IsWindowVisible(main)||IsIconic(main));attempt++)Thread.Sleep(10);
        }
        if(IsWindowVisible(main)&&!IsIconic(main))SetForegroundWindow(main);
        return true;
    }
    private static void LogError(string root,Exception error)
    {
        try { string folder=Path.Combine(root,"evidence");Directory.CreateDirectory(folder);File.AppendAllText(Path.Combine(folder,"launcher-errors.log"),DateTimeOffset.Now.ToString("o")+" "+error.ToString()+Environment.NewLine); }
        catch { }
    }
    [STAThread] private static int Main(string[] args)
    {
        string root=Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),identity;
        using(SHA256 hash=SHA256.Create())identity=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant()))).Replace("-","").Substring(0,24);
        using(Mutex mutex=new Mutex(false,"Local\\XueBuTongLauncher_"+identity))
        {
            bool acquired=false;
            try
            {
                try { acquired=mutex.WaitOne(0); }catch(AbandonedMutexException){acquired=true;}
                if(!acquired){FocusExisting(root,false);return 0;}
                if(FocusExisting(root,false))return 0;
                string python=Path.Combine(root,"python3144","pythonw.exe"),script=Path.Combine(root,"tools","launch_fusion.py");
                if(!File.Exists(python)||!File.Exists(script))throw new FileNotFoundException("启动文件不完整，请将 EXE 保留在完整软件目录中。");
                string arguments="-I -S -B \""+script+"\"";
                foreach(string argument in args)if(argument=="--software-rendering"||argument=="--debug")arguments+=" "+argument;
                ProcessStartInfo start=new ProcessStartInfo(python,arguments);
                start.WorkingDirectory=root;start.UseShellExecute=false;start.CreateNoWindow=true;start.WindowStyle=ProcessWindowStyle.Hidden;
                using(Process child=Process.Start(start)) { child.WaitForExit();if(child.ExitCode!=0)return child.ExitCode; }
                for(int attempt=0;attempt<100;attempt++){if(FocusExisting(root,true))break;Thread.Sleep(100);}
                return 0;
            }
            catch(Exception error)
            {
                LogError(root,error);
                MessageBox.Show(error is FileNotFoundException?error.Message:"软件未能启动，请查看软件目录 evidence 中的 launcher-errors.log。","学不通",MessageBoxButtons.OK,MessageBoxIcon.Error);
                return 1;
            }
            finally {if(acquired)mutex.ReleaseMutex();}
        }
    }
}
