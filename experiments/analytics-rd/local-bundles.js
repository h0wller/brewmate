// Explicitly bundle only the local single-thread targets; no CDN.
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
export const bundles={mvp:{mainModule:mvpWasm,mainWorker:mvpWorker},eh:{mainModule:ehWasm,mainWorker:ehWorker}};
