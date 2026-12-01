import { existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const csc = ["Framework64","Framework"].map(arch => path.join(process.env.WINDIR || "", "Microsoft.NET",arch,"v4.0.30319","csc.exe")).find(existsSync);
if (!csc) throw Error("需要 Windows .NET Framework 4.x C# 编译器。");
mkdirSync(path.join(root,"dist"),{recursive:true});
const result=spawnSync(csc,["/nologo","/target:winexe","/optimize+","/codepage:65001","/out:"+path.join(root,"dist","ReviewMerge.exe"),
  "/reference:System.Windows.Forms.dll","/reference:System.Drawing.dll","/reference:System.Web.Extensions.dll",path.join(root,"desktop","Merge.cs"),path.join(root,"desktop","Program.cs")],
  {cwd:root,stdio:"inherit"});
if (result.status !== 0) process.exit(1);
console.log("Created dist/ReviewMerge.exe");
