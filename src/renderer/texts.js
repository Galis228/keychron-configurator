// Тексты для тренажёра печати: отрывки из классики (общественное достояние) и частотные слова.
'use strict';

export const LIT = {
  ru: [
    { a: 'А. С. Пушкин', t: 'Я помню чудное мгновенье: передо мной явилась ты, как мимолётное виденье, как гений чистой красоты.' },
    { a: 'А. С. Пушкин', t: 'Мой дядя самых честных правил, когда не в шутку занемог, он уважать себя заставил и лучше выдумать не мог.' },
    { a: 'Л. Н. Толстой', t: 'Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему. Всё смешалось в доме Облонских.' },
    { a: 'М. Ю. Лермонтов', t: 'Белеет парус одинокой в тумане моря голубом! Что ищет он в стране далёкой? Что кинул он в краю родном?' },
    { a: 'Н. В. Гоголь', t: 'Чуден Днепр при тихой погоде, когда вольно и плавно мчит сквозь леса и горы полные воды свои.' },
    { a: 'А. П. Чехов', t: 'В человеке должно быть всё прекрасно: и лицо, и одежда, и душа, и мысли.' },
    { a: 'Ф. И. Тютчев', t: 'Люблю грозу в начале мая, когда весенний, первый гром, как бы резвяся и играя, грохочет в небе голубом.' },
    { a: 'А. С. Пушкин', t: 'У лукоморья дуб зелёный; златая цепь на дубе том: и днём и ночью кот учёный всё ходит по цепи кругом.' },
  ],
  uk: [
    { a: 'Т. Г. Шевченко', t: 'Реве та стогне Дніпр широкий, сердитий вітер завива, додолу верби гне високі, горами хвилю підійма.' },
    { a: 'Т. Г. Шевченко', t: 'Як умру, то поховайте мене на могилі, серед степу широкого, на Вкраїні милій.' },
    { a: 'І. П. Котляревський', t: 'Еней був парубок моторний і хлопець хоть куди козак, удавсь на всеє зле проворний, завзятіший од всіх бурлак.' },
    { a: 'Леся Українка', t: 'Гетьте, думи, ви хмари осінні! Тож тепера весна золота! Чи то так у жалю, в голосінні проминуть молодії літа?' },
    { a: 'Т. Г. Шевченко', t: 'Садок вишневий коло хати, хрущі над вишнями гудуть, плугатарі з плугами йдуть, співають ідучи дівчата.' },
  ],
  en: [
    { a: 'Charles Dickens', t: 'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness.' },
    { a: 'Jane Austen', t: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.' },
    { a: 'Herman Melville', t: 'Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, I thought I would sail about a little and see the watery part of the world.' },
    { a: 'Lewis Carroll', t: 'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do.' },
    { a: 'Mark Twain', t: 'Tom! No answer. Tom! No answer. What is gone with that boy, I wonder? You, Tom! The old lady pulled her spectacles down and looked over them about the room.' },
  ],
};

const WORDS = {
  ru: 'и в не на я быть он с что а по это она этот к но они мы как из у который то за свой весь год от так о для ты же все тот мочь вы человек такой его сказать только или ещё бы себя один как уже до время если сам когда другой вот говорить наш мой знать стать при чтобы дело жизнь кто первый очень два день её новый рука даже во со раз где там под можно ну какой после их работа без самый потом надо хотеть ли слово идти большой должен место иметь ничто то сейчас тут лицо каждый друг нет теперь ни глаз тоже тогда видеть вопрос через да здесь дом да потому сторона какой-то думать сделать страна жить чем мир об последний случай голова более делать что-то смотреть ребёнок просто конечно сила российский конец перед несколько вид система всегда работать между три нет понять пойти часть спросить город дать также никто понимать получить отношение лишь второй именно значит дверь'.split(' '),
  uk: 'і в не на я бути він з що а по це вона цей до але вони ми як із у який те за свій весь рік від так о для ти же всі той могти ви людина такий його сказати тільки або ще би себе один уже час якщо сам коли інший ось говорити наш мій знати стати при щоб справа життя хто перший дуже два день її новий рука навіть раз де там під можна який після їх робота без самий потім треба хотіти слово йти великий місце мати зараз тут обличчя кожен друг ні тепер око теж тоді бачити питання через так тут дім тому бік думати зробити країна жити світ останній випадок голова більше робити дивитися дитина просто звичайно сила кінець перед кілька вигляд система завжди працювати між три зрозуміти піти частина запитати місто дати також ніхто розуміти отримати лише другий саме двері'.split(' '),
  en: 'the be to of and a in that have it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us great between need large often hand high place hold turn without world still head under story never last let thought city tree cross since hard start might light'.split(' '),
};

export function randomWords(lang, n = 30) {
  const list = WORDS[lang] || WORDS.en;
  const out = [];
  for (let i = 0; i < n; i++) {
    let w;
    do { w = list[Math.floor(Math.random() * list.length)]; } while (out.length && w === out[out.length - 1]);
    out.push(w);
  }
  return out.join(' ');
}

export function randomPassage(lang, exclude = -1) {
  const list = LIT[lang] || LIT.en;
  let i;
  do { i = Math.floor(Math.random() * list.length); } while (list.length > 1 && i === exclude);
  return { ...list[i], i };
}
