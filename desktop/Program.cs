using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Review {
class Window : Form {
    readonly FlowLayoutPanel panel=new FlowLayoutPanel();
    readonly Label message=new Label{AutoSize=true,MaximumSize=new Size(560,0)};
    readonly CheckBox slides=new CheckBox{Text="课件画面",Checked=true,AutoSize=true}, teacher=new CheckBox{Text="教师画面",Checked=true,AutoSize=true};
    readonly CheckBox encode=new CheckBox{Text="需要统一编码、音轨或时长时，允许重新编码（耗时较长）",AutoSize=true};
    Button export,cancel; Manifest manifest;string source,bin; CancellationTokenSource job;
    public Window() {
        Text="录播复习 · 合并课时";ClientSize=new Size(600,390); MinimumSize=new Size(540,380);
        Font=new Font("Microsoft YaHei UI",10);panel.Dock=DockStyle.Fill;panel.Padding=new Padding(15);
        panel.FlowDirection=FlowDirection.TopDown;panel.WrapContents=false;panel.AutoScroll=true;Controls.Add(panel);
        var sources=Row();Add(sources,"打开复习清单",LoadManifest);Add(sources,"手动选择两课时",Manual);
        var tracks=Row();tracks.Controls.Add(slides);tracks.Controls.Add(teacher);panel.Controls.Add(encode);
        var tools=Row();Add(tools,"选择 FFmpeg 工具目录",()=>{string dir=Folder();if(dir!=null){if(!Tools(dir))throw new IOException("请选择同时含 ffmpeg.exe 与 ffprobe.exe 的目录。");bin=dir;message.Text="已选择媒体工具。";}});
        var actions=Row();export=Add(actions,"选择输出目录并导出",()=>Start());cancel=Add(actions,"取消导出",()=>{if(job!=null)job.Cancel();});cancel.Enabled=false;
        panel.Controls.Add(message);message.Text="先选择清单，或按时间顺序选择已有的 MP4。";
        bin=new[]{AppDomain.CurrentDomain.BaseDirectory}.Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')).FirstOrDefault(Tools);
        FormClosing+=(s,e)=>{if(job!=null){job.Cancel();e.Cancel=true;message.Text="正在取消并清理临时文件…";}};
    }
    static bool Tools(string folder) {return !String.IsNullOrWhiteSpace(folder) && File.Exists(Path.Combine(folder,"ffmpeg.exe")) && File.Exists(Path.Combine(folder,"ffprobe.exe"));}
    FlowLayoutPanel Row(){var row=new FlowLayoutPanel{AutoSize=true,WrapContents=false};panel.Controls.Add(row);return row;}
    Button Add(Control parent,string text,Action action) {
        var b=new Button{Text=text,AutoSize=true};parent.Controls.Add(b);
        b.Click+=(s,e)=>{try{action();}catch(Exception ex){message.Text=ex.Message;}};return b;
    }
    static string Folder(){using(var d=new FolderBrowserDialog())return d.ShowDialog()==DialogResult.OK ? d.SelectedPath : null;}
    static string FilePick(string title,string filter){using(var d=new OpenFileDialog{Title=title,Filter=filter})return d.ShowDialog()==DialogResult.OK ? d.FileName : null;}
    void Set(Manifest m,string directory) {
        manifest=m;source=directory;
        slides.Checked=slides.Enabled=m.parts.All(p=>p.files.ContainsKey("ENCODER"));
        teacher.Checked=teacher.Enabled=m.parts.All(p=>p.files.ContainsKey("INSTRUCTOR"));
        message.Text=String.Join(" → ",m.parts.Select(p=>p.title))+"。勾选要导出的完整机位。";
    }
    void LoadManifest(){string path=FilePick("选择复习清单","复习清单|*.review.json");if(path!=null)Set(Merge.Read(path),Path.GetDirectoryName(path));}
    void Manual() {
        var parts=new[]{new Part{files=new Dictionary<string,string>()},new Part{files=new Dictionary<string,string>()}};
        string dir=null;
        foreach(string c in Merge.Cameras) {
            if(MessageBox.Show("添加"+(c=="ENCODER"?"课件":"教师")+"画面的两段 MP4？","选择机位",MessageBoxButtons.YesNo)!=DialogResult.Yes)continue;
            for(int i=0;i<2;i++) {
                string file=FilePick((c=="ENCODER"?"课件":"教师")+" · "+(i==0?"上":"下")+"半节","MP4 视频|*.mp4");if(file==null)return;
                string folder=Path.GetDirectoryName(file);if(dir!=null && !String.Equals(dir,folder,StringComparison.OrdinalIgnoreCase)) throw new IOException("请从同一个文件夹选择两课时的文件。");
                dir=folder;parts[i].files[c]=Path.GetFileName(file);if(parts[i].title==null)parts[i].title=Path.GetFileNameWithoutExtension(file);
            }
            if(parts[0].files[c]==parts[1].files[c])throw new IOException("上、下半节选中了同一个文件。");
        }
        if(dir!=null)Set(new Manifest{format="tronclass-review/1",parts=parts},dir);
    }
    async void Start() {
        if(job!=null)return;
        if(manifest==null || !Tools(bin)){message.Text="请先选清单或视频，并指定 FFmpeg 工具目录。";return;}
        var cams=new List<string>();if(slides.Checked)cams.Add("ENCODER");if(teacher.Checked)cams.Add("INSTRUCTOR");
        if(cams.Count==0){message.Text="请选择至少一个完整机位。";return;}
        string output=Folder();if(output==null)return;
        job=new CancellationTokenSource();foreach(Control row in panel.Controls)row.Enabled=false;
        cancel.Parent.Enabled=true;export.Enabled=false;cancel.Enabled=true;message.Enabled=true;
        var merger=new Merge(bin,job.Token,msg=>BeginInvoke(new Action(()=>message.Text=msg)));
        bool allow=encode.Checked;
        try {string dest=await Task.Run(()=>merger.Export(manifest,source,output,cams.ToArray(),allow));message.Text="已导出到 "+dest;}
        catch(OperationCanceledException){message.Text="已取消，临时输出已清理。";}
        catch(Exception ex){message.Text=ex.Message;}
        finally{foreach(Control row in panel.Controls)row.Enabled=true;export.Enabled=true;cancel.Enabled=false;job.Dispose();job=null;}
    }
}
static class Program {
    [STAThread] static int Main(string[] args) {
        if(args.Length>0) {
            // Automated integration and scripted local exports use the same engine as the window.
            try {
                if(args.Length<4 || args.Length>5) throw new ArgumentException("用法：工具目录 清单 输出目录 ENCODER,INSTRUCTOR [--encode]");
                string path=Path.GetFullPath(args[1]);var m=Merge.Read(path);
                var dest=new Merge(args[0],CancellationToken.None,Console.Error.WriteLine).Export(m,Path.GetDirectoryName(path),args[2],args[3].Split(','),args.Length==5 && args[4]=="--encode");
                Console.WriteLine(dest);return 0;
            }catch(Exception ex){Console.Error.WriteLine(ex.Message);return 1;}
        }
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);Application.Run(new Window());return 0;
    }
}
}
