import {createWasmDuckDbConnector} from '@sqlrooms/duckdb';
import {tableFromJSON} from 'apache-arrow';
import {bundles} from './local-bundles.js';
import {sql} from './projection.js';
// Compare the actual SQLRooms connector over the same local DuckDB bundle.
// No SQLRooms shell/UI, sync, remote data or AI model.
export async function open(){
 const connector=createWasmDuckDbConnector({bundles,path:':memory:'});
 await connector.initialize();
 return {
  async load(rows){const connection=connector.getConnection();await connection.query('DROP TABLE IF EXISTS cups');await connection.insertArrowTable(tableFromJSON(rows),{name:'cups'})},
  async query(){const result=await connector.query(sql).result;return result.toArray().map(r=>r.toJSON())},
  async close(){await connector.destroy()}
 }
}
