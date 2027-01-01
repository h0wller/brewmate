import * as duckdb from '@duckdb/duckdb-wasm';
import { tableFromJSON } from 'apache-arrow';
import { bundles } from './local-bundles.js';
import { sql } from './projection.js';
export async function open(){
 const bundle=await duckdb.selectBundle(bundles);
 const worker=new Worker(new URL(bundle.mainWorker,location.origin).href);
 const db=new duckdb.AsyncDuckDB({log(){}},worker);
 await db.instantiate(new URL(bundle.mainModule,location.origin).href);
 await db.open({path:':memory:'});
 const connection=await db.connect();
 return {
  async load(rows){await connection.query('DROP TABLE IF EXISTS cups');await connection.insertArrowTable(tableFromJSON(rows),{name:'cups'})},
  async query(){return (await connection.query(sql)).toArray().map(r=>r.toJSON())},
  async close(){await connection.close();await db.terminate();worker.terminate()}
 };
}
