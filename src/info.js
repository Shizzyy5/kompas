// «О школе» — справочная информация для экрана панели: контакты и свободные разделы (история, приём, кружки…).
// Тексты на двух языках: kz и ru. Если один не заполнен, панель покажет другой.
import { bad } from './util.js';

export const INFO_LIMITS = { sections: 20, title: 80, text: 2000, line: 200 };
export const EMPTY_INFO = { contacts: { address: { kz: '', ru: '' }, hours: { kz: '', ru: '' }, director: '', phone: '', email: '', site: '' }, sections: [] };

const clean = (v, max, what) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw bad(`${what}: ожидался текст`);
  // Без управляющих символов, кроме перевода строки; лишние пустые строки схлопываем.
  const s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > max) throw bad(`${what}: не длиннее ${max} символов`);
  return s;
};
const pair = (v, max, what) => {
  if (v !== undefined && v !== null && (typeof v !== 'object' || Array.isArray(v))) throw bad(`${what}: ожидались тексты kz и ru`);
  return { kz: clean(v?.kz, max, what), ru: clean(v?.ru, max, what) };
};
const oneLine = (v, max, what) => clean(v, max, what).replace(/\s*\n\s*/g, ' ');

export function cleanInfo(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Ожидался объект');
  const c = body.contacts ?? {};
  if (typeof c !== 'object' || Array.isArray(c)) throw bad('contacts: ожидался объект');
  const L = INFO_LIMITS.line;
  const contacts = {
    address: pair(c.address, L, 'Адрес'), hours: pair(c.hours, L, 'Режим работы'),
    director: oneLine(c.director, 120, 'Директор'), phone: oneLine(c.phone, 120, 'Телефон'),
    email: oneLine(c.email, 120, 'Эл. почта'), site: oneLine(c.site, 120, 'Сайт'),
  };
  const s = body.sections ?? [];
  if (!Array.isArray(s)) throw bad('sections: ожидался список');
  if (s.length > INFO_LIMITS.sections) throw bad(`Не больше ${INFO_LIMITS.sections} разделов`);
  const sections = s.map((x, i) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad(`Раздел ${i + 1}: ожидался объект`);
    const r = { title: pair(x.title, INFO_LIMITS.title, `Раздел ${i + 1}, заголовок`), text: pair(x.text, INFO_LIMITS.text, `Раздел ${i + 1}, текст`) };
    if (!r.title.kz && !r.title.ru) throw bad(`Раздел ${i + 1}: нет заголовка`, { section: i });
    return r;
  });
  return { contacts, sections };
}

// Пример для демо-школы (тот же, что «Школа № 7» в seed.js).
export const DEMO_INFO = {
  contacts: {
    address: { kz: 'Алматы қ., Абай даңғылы, 100', ru: 'г. Алматы, пр. Абая, 100' },
    hours: { kz: 'Дс–Жм 07:30–19:00, Сб 08:00–14:00', ru: 'Пн–Пт 07:30–19:00, Сб 08:00–14:00' },
    director: 'Ахметова Гульнара Сериковна', phone: '+7 727 000 00 07', email: 'school7@example.kz', site: 'school7.example.kz',
  },
  sections: [
    {
      title: { kz: 'Мектеп туралы', ru: 'О школе' },
      text: {
        kz: 'Мектеп 1965 жылы ашылған. Бүгінде мұнда 1–11 сыныптарда 900-ге жуық оқушы оқиды.\nОқыту қазақ және орыс тілдерінде жүргізіледі.',
        ru: 'Школа открыта в 1965 году. Сегодня в ней учатся около 900 учеников 1–11 классов.\nОбучение ведётся на казахском и русском языках.',
      },
    },
    {
      title: { kz: 'Директордың қабылдауы', ru: 'Приём у директора' },
      text: { kz: 'Сейсенбі және бейсенбі, 15:00–17:00, 205-кабинет.\nАлдын ала жазылу — қабылдау бөлмесінде немесе телефон арқылы.', ru: 'Вторник и четверг, 15:00–17:00, кабинет 205.\nЗапись заранее — в приёмной или по телефону.' },
    },
    {
      title: { kz: '1-сыныпқа қабылдау', ru: 'Приём в 1 класс' },
      text: { kz: 'Өтінімдер 1 сәуірден 1 тамызға дейін egov.kz порталы арқылы қабылданады.\nҚұжаттар: туу туралы куәлік, медициналық анықтама (063 және 026 нысандары), 2 фотосурет.', ru: 'Заявления принимаются с 1 апреля по 1 августа через портал egov.kz.\nДокументы: свидетельство о рождении, медицинские справки (формы 063 и 026), 2 фотографии.' },
    },
    {
      title: { kz: 'Үйірмелер мен секциялар', ru: 'Кружки и секции' },
      text: { kz: 'Робототехника, шахмат, домбыра, волейбол, футбол, бейнелеу өнері.\nКестесі — 1-қабаттағы хабарландыру тақтасында.', ru: 'Робототехника, шахматы, домбра, волейбол, футбол, изобразительное искусство.\nРасписание — на доске объявлений на 1 этаже.' },
    },
    {
      title: { kz: 'Оқушыларға арналған ережелер', ru: 'Правила для учащихся' },
      text: { kz: 'Сабаққа 10 минут бұрын келіңіз.\nМектеп формасы міндетті.\nСабақ кезінде телефон дыбыссыз режимде болуы керек.', ru: 'Приходите за 10 минут до урока.\nШкольная форма обязательна.\nВо время урока телефон должен быть без звука.' },
    },
  ],
};
