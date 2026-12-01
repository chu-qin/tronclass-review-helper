using System;
using System.IO;
using System.Threading;
using Review;

class MergeFailure {
    static int Main(string[] args) {
        try { Merge.CheckSpace(0, 1); return 1; } catch(IOException) {}
        using(var source = new CancellationTokenSource()) {
            var merge = new Merge(args[0], source.Token, message => {
                if(message.Contains("INSTRUCTOR")) source.Cancel();
            });
            try {
                merge.Export(Merge.Read(args[1]), Path.GetDirectoryName(args[1]), args[2], Merge.Cameras, false);
                return 1;
            } catch(OperationCanceledException) { return 0; }
        }
    }
}
