// Pin the document working-memory allowance through the production child
// inheritance mechanism (CORE_DOCUMENT_MEMORY_INHERITED/BYTES) before any
// host module samples OS memory. The >32 MiB parser and >64 MiB chunked
// transfer contracts are wire/admission behavior given an allowance, not a
// claim about this host's free memory: startup sampling (async macOS vm_stat
// free+inactive, or the in-process fallback chain where vm_stat is unavailable)
// legitimately varies with host memory state, and these contracts must stay
// deterministic on every host.
process.env.CORE_DOCUMENT_MEMORY_INHERITED = '1'
process.env.CORE_DOCUMENT_MEMORY_BYTES = String(1024 * 1024 * 1024)
