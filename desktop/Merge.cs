using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Globalization;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Web.Script.Serialization;

namespace Review {
public sealed class Part {
    public string title { get; set; }
    public Dictionary<string,string> files { get; set; }
    public string[] silent { get; set; }
    public double offset { get; set; }
}
public sealed class Manifest {
    public string format { get; set; }
    public Part[] parts { get; set; }
}
public class Merge {
    public static readonly string[] Cameras = {"ENCODER","INSTRUCTOR"};
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    readonly string tools;
    readonly CancellationToken token;
    readonly Action<string> status;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    static string Num(double d) { return d.ToString("0.######", Inv); }
    public Merge(string bin, CancellationToken cancel, Action<string> report) {tools=bin; token=cancel; status=report;}
    public static Manifest Read(string file) {
        if (new FileInfo(file).Length > 128000) throw new IOException("清单过大。");
        var m=Json.Deserialize<Manifest>(File.ReadAllText(file));
        if (m==null || m.format!="tronclass-review/1" || m.parts==null || m.parts.Length<1 || m.parts.Length>2) throw new IOException("清单格式或课时数不兼容。");
        foreach (var p in m.parts) {
            if (p==null || p.files==null || p.files.Count==0 || Math.Abs(p.offset)>60 ||
                p.files.Any(x=>!Cameras.Contains(x.Key) || String.IsNullOrWhiteSpace(x.Value) ||
                x.Value.IndexOfAny(Path.GetInvalidFileNameChars())>=0 || Path.GetFileName(x.Value)!=x.Value ||
                !x.Value.EndsWith(".mp4",StringComparison.OrdinalIgnoreCase))) throw new IOException("清单中的机位、偏移或文件名无效。");
        }
        return m;
    }
    static string Quote(string s) {
        if(s.Contains("\"")) throw new IOException("参数中存在无效引号。");
        return "\"" + s + "\"";
    }
    string Run(string program, params string[] args) {
        token.ThrowIfCancellationRequested();
        var info=new ProcessStartInfo(Path.Combine(tools,program+".exe"),String.Join(" ",args.Select(Quote)));
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        info.StandardOutputEncoding=Encoding.UTF8;info.StandardErrorEncoding=Encoding.UTF8;
        using(var proc=Process.Start(info)) {
            var output=proc.StandardOutput.ReadToEndAsync();var errors=proc.StandardError.ReadToEndAsync();
            while(!proc.WaitForExit(120)) if(token.IsCancellationRequested) {
                try{proc.Kill();}catch(InvalidOperationException){} proc.WaitForExit();token.ThrowIfCancellationRequested();
            }
            string err=errors.Result; string stdout=output.Result; token.ThrowIfCancellationRequested();
            if(proc.ExitCode!=0) throw new IOException(program+" 失败："+err.Substring(Math.Max(0,err.Length-700)));
            return stdout;
        }
    }
    class Media { public string path, signature; public double duration; public bool audio, copyable; }
    static string Field(Dictionary<string,object> data,string key) {object v;return data.TryGetValue(key,out v) ? Convert.ToString(v,Inv) : "";}
    Media Probe(string file) {
        var result=Json.Deserialize<Dictionary<string,object>>(Run("ffprobe","-v","error","-protocol_whitelist","file,pipe","-f","mov","-show_format","-show_streams","-show_data_hash","sha256","-of","json",file));
        var streams=((System.Collections.IEnumerable)result["streams"]).Cast<Dictionary<string,object>>().ToArray();
        var format=(Dictionary<string,object>)result["format"];
        var v=streams.FirstOrDefault(x=>Field(x,"codec_type")=="video");
        if(v==null) throw new IOException("文件没有视频轨："+Path.GetFileName(file));
        double seconds=Double.Parse(Field(format,"duration"),Inv);
        if(seconds<=0 || Double.IsNaN(seconds) || Double.IsInfinity(seconds)) throw new IOException("无法确定录播时长。");
        string[] fields={"codec_type","codec_name","profile","level","extradata_hash","codec_tag_string","width","height","pix_fmt","sample_aspect_ratio","r_frame_rate","time_base","sample_rate","channels","channel_layout","color_space","color_transfer"};
        var audio=streams.Where(x=>Field(x,"codec_type")=="audio").ToArray();
        bool simple=streams.Length==1+audio.Length && audio.Length<=1 && streams[0]==v && Field(v,"codec_name")=="h264" && audio.All(x=>Field(x,"codec_name")=="aac");
        foreach (var stream in streams) {
            double length,start;
            if(!Double.TryParse(Field(stream,"duration"),NumberStyles.Float,Inv,out length) || Math.Abs(length-seconds)>.08 ||
               !Double.TryParse(Field(stream,"start_time"),NumberStyles.Float,Inv,out start) || Math.Abs(start)>.04) simple=false;
        }
        return new Media { path=file,duration=seconds,audio=audio.Length>0,copyable=simple,signature=String.Join("|",streams.Select(x=>String.Join(",",fields.Select(k=>Field(x,k))))) };
    }
    static bool Silent(Part p,string camera) {return (p.silent ?? new string[0]).Contains(camera);}
    internal static void CheckSpace(long available, double required) {
        if(available < required + 1048576) throw new IOException("目标磁盘可用空间不足。");
    }
    public string Export(Manifest m,string source,string parent,string[] cams,bool allowEncode) {
        if(cams.Length==0 || cams.Distinct().Count()!=cams.Length || cams.Any(c=>!Cameras.Contains(c) || !m.parts.All(p=>p.files.ContainsKey(c)))) throw new IOException("机位没有覆盖全部课时。");
        var clips=m.parts.Select(p=>cams.ToDictionary(c=>c,c=>Probe(Path.Combine(source,p.files[c])))).ToArray();
        // If the audible perspective changes between halves, normalise to one continuous audio track.
        var clocks=clips.Select((v,i)=>cams.FirstOrDefault(c=>!Silent(m.parts[i],c) && v[c].audio) ?? cams.First()).ToArray();
        var lengths=clips.Select((v,i)=>v[clocks[i]].duration).ToArray();
        bool copy=clocks.Distinct().Count()==1 && cams.All(c=>clips.All(v=>v[c].copyable && v[c].signature==clips[0][c].signature)) &&
            clips.Select((v,i)=>cams.All(c=>Math.Abs(v[c].duration-lengths[i])<=0.04 && Silent(m.parts[i],c)==Silent(m.parts[0],c)) && (cams.Length==1 || m.parts[i].offset==0)).All(x=>x);
        if(!copy && !allowEncode) throw new InvalidOperationException("两段视频的编码、时长、音轨或机位偏移需要统一。勾选允许重新编码后再导出。");
        var required=clips.Sum(d=>d.Values.Sum(v=>(double)new FileInfo(v.path).Length))*1.15;
        if(!copy) required=Math.Max(required, lengths.Sum()*cams.Length*1250000*2.25);
        CheckSpace(new DriveInfo(Path.GetPathRoot(Path.GetFullPath(parent))).AvailableFreeSpace, required);
        string temp=Path.Combine(parent,".review-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try {
            var names=new Dictionary<string,string>();
            foreach(var c in cams) {
                var inputs=new List<string>();
                for(int i=0;i<clips.Length;i++) {
                    var media=clips[i][c];
                    if(copy){inputs.Add(media.path);continue;}
                    status("正在统一第 "+(i+1)+" 课时 · "+c);
                    var sound=clips[i][clocks[i]];
                    double shift=c==clocks[i] ? 0 : m.parts[i].offset;
                    // Keep at least one frame for padding when the requested offset exceeds a short clip.
                    double skip=Math.Min(Math.Max(0,shift),Math.Max(0,media.duration-0.1));
                    string pad=Num(Math.Max(0,-shift)), len=Num(lengths[i]);
                    var args=new List<string>{"-nostdin","-v","error","-n","-ss",Num(skip),"-i",media.path};
                    if(sound.audio && !Silent(m.parts[i],clocks[i])) args.AddRange(new[]{"-i",sound.path,"-map","0:v:0","-map","1:a:0"});
                    else args.AddRange(new[]{"-f","lavfi","-i","anullsrc=r=48000:cl=stereo","-map","0:v:0","-map","1:a:0"});
                    string normalized=Path.Combine(temp,c+"-"+i+".mp4");
                    args.AddRange(new[]{"-vf","fps=25,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=start_mode=clone:start_duration="+pad+":stop_mode=clone:stop_duration="+len,
                        "-af","aresample=48000,apad","-t",len,"-c:v","libx264","-preset","veryfast","-crf","21","-maxrate","8M","-bufsize","16M","-pix_fmt","yuv420p","-c:a","aac","-ar","48000","-ac","2","-b:a","128k",normalized});
                    Run("ffmpeg",args.ToArray());inputs.Add(normalized);
                }
                token.ThrowIfCancellationRequested(); status("正在拼接和校验 "+c);
                string list=Path.Combine(temp,c+".txt");
                File.WriteAllLines(list,inputs.Select(f=>"file '"+Path.GetFullPath(f).Replace("\\","/").Replace("'","'\\''")+"'"),new UTF8Encoding(false));
                names[c]=c=="ENCODER" ? "课件.mp4" : "教师.mp4";string output=Path.Combine(temp,names[c]);
                Run("ffmpeg","-nostdin","-v","error","-n","-f","concat","-safe","0","-protocol_whitelist","file,pipe","-i",list,"-map","0:v:0","-map","0:a:0?","-c","copy","-movflags","+faststart",output);
                var result=Probe(output);
                if(Math.Abs(result.duration-lengths.Sum())>.25) throw new IOException("导出时长与课时总长不符。");
                foreach(double at in lengths.Length==2 ? new[]{Math.Max(0,lengths[0]-.15),Math.Min(lengths.Sum()-.05,lengths[0]+.05)} : new[]{0.0}) {
                    string hash=Run("ffmpeg","-nostdin","-v","error","-xerror","-ss",Num(Math.Max(0,at)),"-i",output,"-map","0:v:0","-frames:v","1","-f","framemd5","-");
                    if(!hash.Split('\n').Any(line=>line.StartsWith("0,"))) throw new IOException("拼接点画面校验失败。");
                }
                File.Delete(list);if(!copy) foreach(var f in inputs) File.Delete(f);
            }
            var merged=new Part { title=m.parts[0].title, files=names, offset=0,
                silent=copy ? cams.Where(c=>Silent(m.parts[0],c)).ToArray() : cams.Skip(1).ToArray() };
            var finalManifest=new Manifest{format="tronclass-review/1",parts=new[]{merged}};
            File.WriteAllText(Path.Combine(temp,"lesson.review.json"),Json.Serialize(finalManifest),new UTF8Encoding(false));
            token.ThrowIfCancellationRequested();
            string dest=Path.Combine(parent,"复习录播-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,6));
            Directory.Move(temp,dest);return dest;
        } finally {if(Directory.Exists(temp)) Directory.Delete(temp,true);}
    }
}
}
