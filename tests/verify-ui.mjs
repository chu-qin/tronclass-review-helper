// Node starts and stops the loopback fixture so that all generated media is cleaned up.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const long=process.argv[2]==="--long";
const fixture=spawn(process.execPath,["tests/browser-fixture.mjs",...(long?["--long"]:[])],{cwd:root,stdio:["pipe","pipe","inherit"]});
const lines=createInterface({input:fixture.stdout});
async function run(file,args){
  const job=spawn(process.execPath,[file,...args],{cwd:root,stdio:"inherit"});
  const [code]=await once(job,"exit");if(code!==0)throw Error(file+" failed ("+code+")");
}
try {
  let url;
  for await (const line of lines){if(line.startsWith("Browser fixture: ")){url=line.slice(17);break;}}
  if(!url)throw Error("Local fixture did not start");
  if(long) {
    const checks=await Promise.allSettled([
      run("tests/measure-playback.mjs",[url]),
      run("tests/seek-playback.mjs",[url])
    ]);
    const failed=checks.find(check=>check.status==="rejected");
    if(failed) throw failed.reason;
  } else {
    await run("tests/frontend.mjs",[url,...process.argv.slice(2)]);
    if(process.platform==="win32" && process.env.REVIEW_FFMPEG_DIR) await run("tests/offline-ui.mjs",[url]);
  }
} finally {
  if(fixture.exitCode===null){const stopped=once(fixture,"exit");fixture.stdin.end("stop\n");await stopped;}
}
