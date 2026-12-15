// «Перед работой» (12/15/26): что заполнить новому кабинету на dispatch4you.pro, свой
// ключ ИИ кабинета и понятные места там, где в кабинете чего-то нет. en и ru полностью,
// остальные языки — английский фолбэк t().

export const setupDict = {
  'setup.title': { ru: 'Перед работой', en: 'Before you start', es: 'Antes de empezar', uk: 'Перед роботою' },
  'setup.subtitle': {
    ru: 'Заполните это — тогда счета, Driver Info и чтение Rate Con заработают.',
    en: 'Fill these in so invoices, Driver Info and Rate Con reading work.',
  },
  'setup.progress': { ru: 'готово {done} из {total}', en: '{done} of {total} done' },
  'setup.allDone': { ru: 'Всё настроено — можно работать.', en: 'All set — ready to work.' },
  'setup.fill': { ru: 'Заполнить', en: 'Fill in' },
  'setup.open': { ru: 'Настроить', en: 'Set up' },
  'setup.item.company': { ru: 'Название компании и MC', en: 'Company name and MC' },
  'setup.item.company.hint': { ru: 'Идёт в счёт брокеру и в Driver Info.', en: 'Goes on the broker invoice and into Driver Info.' },
  'setup.item.contacts': { ru: 'Адрес, почта и телефон компании', en: 'Company address, email and phone' },
  'setup.item.contacts.hint': { ru: 'Брокер видит их в счёте и платит по ним.', en: 'The broker sees them on the invoice and pays to them.' },
  'setup.item.phone': { ru: 'Мой номер телефона', en: 'My phone number' },
  'setup.item.phone.hint': { ru: 'Для блока Driver Info, который вы отправляете брокеру.', en: 'For the Driver Info block you send to brokers.' },
  'setup.item.truck': { ru: 'Первый трак', en: 'First truck' },
  'setup.item.truck.hint': { ru: 'Номер, расход и оплата водителя — для прибыли по грузу.', en: 'Number, MPG and driver pay — for profit per load.' },
  'setup.item.driver': { ru: 'Водитель и его телефон у каждого трака', en: 'A driver and phone on every truck' },
  'setup.item.driver.hint': { ru: 'Без водителя: {n}. Нажмите — откроется такой трак.', en: 'Without a driver: {n}. Click to open that truck.' },
  'setup.item.driver.first': { ru: 'Сначала добавьте трак.', en: 'Add a truck first.' },
  'setup.item.ai': { ru: 'ИИ для чтения Rate Con', en: 'AI for reading Rate Cons' },
  'setup.item.ai.hint': { ru: 'Свой бесплатный ключ Gemini — груз заполнится из PDF сам.', en: 'Your own free Gemini key — loads fill in from the PDF.' },
  'setup.notInWorkspace': {
    ru: 'В своём кабинете не подключаются Telegram и GPS траков: водителю пишите со своего телефона, место трака меняйте на карточке трака.',
    en: 'Telegram and truck GPS are not available in your own workspace: text drivers from your phone and set the truck location on the truck card.',
  },

  'setup.company.heading': { ru: 'Компания — для счёта и Driver Info', en: 'Company — for invoices and Driver Info' },

  'setup.ai.heading': { ru: 'ИИ — чтение Rate Con', en: 'AI — Rate Con reading' },
  'setup.ai.what': {
    ru: 'ИИ сам заполняет груз из Rate Con и проверяет BOL/POD. Нужен свой ключ Google Gemini — он бесплатный, карта не нужна.',
    en: 'AI fills in the load from the Rate Con and checks BOL/POD. It needs your own Google Gemini key — free, no card needed.',
  },
  'setup.ai.step1': { ru: 'Откройте Google AI Studio и войдите своим Google-аккаунтом.', en: 'Open Google AI Studio and sign in with your Google account.' },
  'setup.ai.step2': { ru: 'Нажмите «Create API key» и скопируйте ключ.', en: 'Click "Create API key" and copy the key.' },
  'setup.ai.step3': { ru: 'Вставьте ключ ниже и нажмите «Проверить и сохранить».', en: 'Paste it below and click "Check and save".' },
  'setup.ai.openStudio': { ru: 'Открыть Google AI Studio', en: 'Open Google AI Studio' },
  'setup.ai.placeholder': { ru: 'Ключ, начинается с AIza…', en: 'Key, starts with AIza…' },
  'setup.ai.save': { ru: 'Проверить и сохранить', en: 'Check and save' },
  'setup.ai.checking': { ru: 'Проверяю ключ…', en: 'Checking the key…' },
  'setup.ai.on': { ru: 'ИИ включён — Rate Con читается сам.', en: 'AI is on — Rate Cons are read automatically.' },
  'setup.ai.off': { ru: 'ИИ выключен — груз пока заполняется вручную.', en: 'AI is off — loads are filled in by hand for now.' },
  'setup.ai.replace': { ru: 'Заменить ключ', en: 'Replace key' },
  'setup.ai.remove': { ru: 'Удалить ключ', en: 'Remove key' },
  'setup.ai.saved': { ru: 'Ключ работает — ИИ включён.', en: 'The key works — AI is on.' },
  'setup.ai.removed': { ru: 'Ключ удалён — ИИ выключен.', en: 'Key removed — AI is off.' },
  'setup.ai.badFormat': {
    ru: 'Это не похоже на ключ — скопируйте его целиком из Google AI Studio.',
    en: "That doesn't look like a key — copy the whole key from Google AI Studio.",
  },
  'setup.ai.button': { ru: 'Настроить ИИ', en: 'Set up AI' },

  'setup.telegram.title': { ru: 'Telegram в своём кабинете не подключается', en: 'Telegram is not available in your own workspace' },
  'setup.telegram.text': {
    ru: 'Пишите водителям со своего телефона. Rate Con и документы добавляйте в груз кнопкой «+ Груз» или в разделе «Документы».',
    en: 'Text drivers from your phone. Add Rate Cons and papers with "+ Load" or in Documents.',
  },
  'nav.setupLeft': { ru: 'Осталось настроить', en: 'Left to set up' },
} as const
