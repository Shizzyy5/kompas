// Для тестов: мини-SQL с «файлом» в памяти — при закрытии база сохраняется через export(),
// при открытии того же пути загружается (так же, как онлайн-версия сохраняет её в браузере).
import { DatabaseSync as Base, StatementSync } from './shims/minisql.js';
const store = new Map();
export class DatabaseSync extends Base {
  #path;
  constructor(path) { globalThis.KOMPAS_DB_BYTES = store.get(path) || null; super(); globalThis.KOMPAS_DB_BYTES = null; this.#path = path; }
  close() { store.set(this.#path, this.export()); }
}
export { StatementSync };
