// Онлайн-версия без библиотеки Excel: импорт и выгрузка .xlsx работают только в установленной программе.
const off = () => { throw Object.assign(new Error('Импорт из Excel в онлайн-версии недоступен — он работает в установленной программе.'), { status: 400 }); };
export default { get Workbook() { return off(); } };
