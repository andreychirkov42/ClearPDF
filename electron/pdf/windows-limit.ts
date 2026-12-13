import koffi from "koffi";

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x100;
const WORKER_COMMIT_LIMIT = 2 * 1024 ** 3;

// JOBOBJECT_EXTENDED_LIMIT_INFORMATION, with the six 64-bit IO_COUNTERS fields.
const limits = koffi.struct({
  processTime: "int64_t", jobTime: "int64_t", flags: "uint32_t",
  minWorkingSet: "size_t", maxWorkingSet: "size_t", activeProcesses: "uint32_t",
  affinity: "uintptr_t", priority: "uint32_t", schedulingClass: "uint32_t",
  counters: "uint64_t[6]", processMemory: "size_t", jobMemory: "size_t",
  peakProcessMemory: "size_t", peakJobMemory: "size_t",
});

export function limitWorkerMemory() {
  const kernel = koffi.load("kernel32.dll");
  const create = kernel.func("intptr_t __stdcall CreateJobObjectW(void *, const char16_t *)");
  const set = kernel.func("int __stdcall SetInformationJobObject(intptr_t, int, void *, uint32_t)");
  const assign = kernel.func("int __stdcall AssignProcessToJobObject(intptr_t, intptr_t)");
  const current = kernel.func("intptr_t __stdcall GetCurrentProcess()");
  const close = kernel.func("int __stdcall CloseHandle(intptr_t)");
  const job = create(null, null);
  if (!job) throw new Error("CreateJobObjectW failed");
  try {
    const buffer = Buffer.alloc(koffi.sizeof(limits));
    koffi.encode(buffer, limits, { flags: JOB_OBJECT_LIMIT_PROCESS_MEMORY, processMemory: WORKER_COMMIT_LIMIT });
    if (!set(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, buffer, buffer.length) || !assign(job, current())) {
      throw new Error("Cannot limit PDFium process memory");
    }
  } finally {
    // The association lasts until the worker exits, even after the job handle is closed.
    if (!close(job)) throw new Error("CloseHandle failed");
  }
}
