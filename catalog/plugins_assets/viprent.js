// @name VIP Rent
// @author @твой_ник
// @version 1.1
// @description Автоматическая аренда VIP-приваток: вход в Roblox по куке, автопоиск приваток, игры по ID, автодобавление лотов, выдача ссылки, таймеры, продление, напоминания, статистика.
// @banner https://raw.githubusercontent.com/kaykayden229-ui/funpaytools-viprent/refs/heads/main/catalog/plugins_assets/viprent_banner.png

(function () {
    // Первым делом показываем заглушку настроек: если дальше что-то упадёт, в карточке будет видно, что плагин запустился.
    var SLOT = typeof PLUGIN_SLOT_KEY !== "undefined" && PLUGIN_SLOT_KEY ? PLUGIN_SLOT_KEY :
        (typeof PLUGIN_ID !== "undefined" ? "settings_" + PLUGIN_ID : "settings_viprent");
    try { window.fpt.ui.setSlot(SLOT, { type: "Column", children: [{ type: "Text", text: "VIP Rent запускается...", bold: true }] }); } catch (e0) {}

    var TAG = "[viprent]", NS_STORE = "", NS_UI = "vr_";
    var DONE_KEY = "vr_done_orders_v1";   // обработанные заказы (антидубль)

    // ---------------------------------------------------------------- общая часть: одинаково работает на Android и на компьютере
    var REAL = window.fpt;
    var DESKTOP = false;
    try { DESKTOP = REAL.app.platform === "desktop"; } catch (e) {}
    // На Android хранилище и значения полей общие для всех плагинов, поэтому свои ключи помечаем приставкой.
    var fpt = REAL;
    if (!DESKTOP) {
        fpt = Object.create(REAL);
        fpt.on = function (ev, fn) { return REAL.on(ev, fn); };
        fpt.storage = {
            get: function (k) { return REAL.storage.get(NS_STORE + k); },
            set: function (k, v) { return REAL.storage.set(NS_STORE + k, typeof v === "string" ? v : JSON.stringify(v)); },
        };
        fpt.ui = {
            setSlot: function (k, ui) { return REAL.ui.setSlot(k, ui); },
            removeSlot: function (k) { return REAL.ui.removeSlot(k); },
            getState: function (k) { return REAL.ui.getState(NS_UI + k); },
            setState: function (k, v) { return REAL.ui.setState(NS_UI + k, String(v)); },
        };
    }

    function log(m) { try { fpt.app.log(TAG + " " + m); } catch (e) {} }
    function now() { return Date.now() / 1000; }
    function load(key, def) {
        try {
            var raw = fpt.storage.get(key);
            if (raw === null || raw === undefined || raw === "") return def;
            var v = typeof raw === "string" ? JSON.parse(raw) : raw;
            return v === null || v === undefined ? def : v;
        } catch (e) { return def; }
    }
    function save(key, val) {
        try { fpt.storage.set(key, JSON.stringify(val)); } catch (e) { log("не сохранилось " + key + ": " + e); }
    }
    function num(v) {
        if (typeof v === "number") return isFinite(v) ? v : 0;
        var s = String(v === null || v === undefined ? "" : v).replace(/[^\d.,\-]/g, "");
        if (s.indexOf(",") >= 0 && s.indexOf(".") >= 0) s = s.replace(/,/g, ""); else s = s.replace(",", ".");
        var n = parseFloat(s);
        return isFinite(n) ? n : 0;
    }
    function int(v, def) { var n = parseInt(String(v).replace(/[^\d\-]/g, ""), 10); return isFinite(n) ? n : (def === undefined ? 0 : def); }
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function fill(tpl, vars) {
        return String(tpl || "").replace(/\{(\w+)\}/g, function (m, k) {
            return vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m;
        });
    }
    function norm(s) { return String(s || "").replace(/[​-‍]/g, "").replace(/\s+/g, " ").trim().toLowerCase(); }
    function two(n) { return (n < 10 ? "0" : "") + n; }
    function when(ts) {
        var d = new Date(ts * 1000);
        return two(d.getDate()) + "." + two(d.getMonth() + 1) + "." + d.getFullYear() + " " + two(d.getHours()) + ":" + two(d.getMinutes());
    }
    function lastErr() { try { var e = fpt.lastError && fpt.lastError(); return e ? " (" + e + ")" : ""; } catch (x) { return ""; } }

    // оповещения FunPay в чате (оплата, подтверждение, отзыв, возврат) это не слова покупателя
    var SYSTEM_RX = /оплатил заказ|подтвердил успешное выполнение|написал отзыв к заказу|изменил отзыв к заказу|удалил отзыв к заказу|вернул деньги покупателю|заказ #?[A-Z0-9]+ открыт повторно|has paid for order|confirmed that order|has given feedback|has edited their feedback|has refunded|сплатив замовлення|підтвердив успішне виконання|написав відгук|повернув гроші/i;
    function msgInfo(m) {
        m = m || {};
        var text = String(m.text || "");
        return {
            chatId: String(m.chatId || ""), text: text, mine: !!m.isMe,
            system: !!m.isSystem || SYSTEM_RX.test(text),
            name: String(m.username || m.chatName || ""),
            authorId: String(m.authorId || ""),
        };
    }

    // На Android в событии приходит только строка из списка чатов: длинное сообщение там обрезано. Полный текст берём из переписки.
    function fullMsg(m) {
        if (DESKTOP || !m.chatId) return m;
        var h = null;
        try { h = fpt.chat.getHistory(m.chatId); } catch (e) {}
        var last = h && h.length ? h[h.length - 1] : null;
        if (!last) return m;
        m.text = String(last.text || m.text);
        m.mine = !!last.isMe;
        m.system = SYSTEM_RX.test(m.text) || String(last.authorId || "") === "0" || !!last.badge;
        return m;
    }
    // Новый заказ. На Android приложение шлёт это событие только при включённых напоминаниях о заказах и повторяет его,
    // поэтому оплату ловим ещё и по сообщению FunPay, а каждый заказ разбираем один раз за запуск.
    var lookedOrders = {};
    function onOrder(fn) {
        function once(e) {
            if (!e || !e.orderId) return;
            var id = String(e.orderId).replace(/^#/, "");
            if (lookedOrders[id]) return;
            lookedOrders[id] = 1;
            e.orderId = id;
            fn(e);
        }
        fpt.on("onNewOrder", once);
        if (!DESKTOP) {
            fpt.on("onNewMessage", function (raw) {
                var text = String((raw && raw.text) || "");
                if (!/оплатил заказ|has paid for order|paid for order|сплатив замовлення/i.test(text)) return;
                var m = /#([A-Za-z0-9]{6,12})/.exec(text);
                if (m) once({ orderId: m[1], chatId: raw.chatId, buyerName: raw.username || "", text: text });
            });
        }
    }

    function sendTo(chatId, text) {
        if (!chatId || !text) return false;
        var ok = false;
        try { ok = fpt.chat.send(String(chatId), String(text)); } catch (e) { log("сообщение не ушло: " + e); return false; }
        if (ok === false) log("сообщение не ушло" + lastErr());
        return ok !== false;
    }
    function notify(title, text) {
        try { fpt.app.notify(String(title), String(text || "")); } catch (e) {}
        log(title + (text ? ": " + text : ""));
    }
    function refundOrder(orderId) {
        try { return fpt.orders.refund(String(orderId)) !== false; } catch (e) { return false; }
    }
    function lotActive(lotId, on) {
        try { return fpt.lots.toggle(String(lotId), !!on) !== false; } catch (e) { return false; }
    }

    // --- сеть. На Android есть только GET и POST, заголовки передаются строкой JSON, заголовков ответа нет, а свой Cookie приложение не пропускает.
    function hdr(headers) { return DESKTOP ? (headers || {}) : JSON.stringify(headers || {}); }
    var CAN_ANY_METHOD = DESKTOP || (function () { try { return typeof fpt.network.request === "function"; } catch (e) { return false; } })();
    function http(method, url, body, headers) {
        method = String(method || "GET").toUpperCase();
        var r = null;
        try {
            if (DESKTOP || (CAN_ANY_METHOD && method !== "GET" && method !== "POST")) {
                r = fpt.network.request(method, url, body === undefined ? null : body, hdr(headers));
            } else if (method === "GET") {
                r = fpt.network.get(url, hdr(headers));
            } else if (method === "POST") {
                r = fpt.network.post(url, body === undefined || body === null ? "" : body, hdr(headers));
            } else {
                return { code: 0, body: "", json: null, headers: {}, error: "Запрос " + method + " на Android пока недоступен" };
            }
        } catch (e) {
            return { code: 0, body: "", json: null, headers: {}, error: String(e) };
        }
        if (typeof r === "string") { try { r = JSON.parse(r); } catch (e2) { r = { code: 200, body: r }; } }
        r = r || {};
        var out = { code: Number(r.code) || 0, body: String(r.body === undefined || r.body === null ? "" : r.body), headers: r.headers || {}, error: r.error || "" };
        out.json = r.json !== undefined && r.json !== null ? r.json : null;
        if (out.json === null && out.body) { try { out.json = JSON.parse(out.body); } catch (e3) {} }
        return out;
    }
    function header(res, name) {
        var h = (res && res.headers) || {}, low = name.toLowerCase();
        for (var k in h) if (k.toLowerCase() === low) return h[k];
        return "";
    }
    function form(obj) {
        return Object.keys(obj).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(obj[k]); }).join("&");
    }
    function postJson(url, obj, headers) {
        var h = { "Content-Type": "application/json", "Accept": "application/json" };
        for (var k in (headers || {})) h[k] = headers[k];
        return http("POST", url, JSON.stringify(obj || {}), h);
    }
    function funpayGet(path) {
        var url = /^https?:/.test(path) ? path : "https://funpay.com/" + String(path).replace(/^\/+/, "");
        return http("GET", url, null, { "Accept": "text/html" });
    }

    // --- заказ в одном виде для обеих платформ
    function orderInfo(orderId, eventText) {
        var d = null;
        for (var attempt = 0; attempt < 2 && !d; attempt++) {
            try { d = fpt.orders.getDetails(String(orderId)); } catch (e) {}
        }
        if (!d) return null;
        var params = {};
        if (Array.isArray(d.params)) d.params.forEach(function (p) { if (p && p.name) params[p.name] = p.value; });
        else if (d.params && typeof d.params === "object") params = d.params;
        var title = String(d.lotName || d.shortDesc || "");
        var parts = [title], amount = 0;
        for (var k in params) {
            parts.push(String(params[k]));
            if (!amount && /количество|кол-во|quantity|кількість|часы|часов|hours?|время|срок|duration/i.test(k)) amount = int(params[k], 0);   // [viprent] ещё «Часы»/«Время»/«Срок»
        }
        if (!amount && eventText) { var q = /(\d+)\s*шт/.exec(String(eventText)); if (q) amount = int(q[1], 0); }
        var lotId = String(d.lotId || "");
        if (!lotId && d.lotUrl) { var lm = /[?&]id=(\d+)/.exec(String(d.lotUrl)); if (lm) lotId = lm[1]; }
        return {
            id: String(d.orderId || d.id || orderId).replace(/^#/, ""),
            title: title, text: parts.join("\n"), amount: amount > 0 ? amount : 1, price: num(d.price),
            game: String(d.game || d.gameTitle || ""), buyerName: String(d.buyerName || ""), buyerId: String(d.buyerId || ""),
            lotId: lotId, chatId: String(d.chatId || ""), status: String(d.status || ""),
            hasReview: !!d.hasReview, stars: int(d.reviewStars || d.reviewRating || 0, 0), iAmBuyer: !!(d.iAmBuyer || d.isBuyer),
        };
    }
    // оценка в отзыве: если приложение её не отдало, читаем со страницы заказа
    function reviewStars(orderId) {
        var o = orderInfo(orderId);
        if (o && o.stars > 0) return o.stars;
        if (o && !o.hasReview && DESKTOP) return 0;
        var r = funpayGet("orders/" + String(orderId).replace(/^#/, "") + "/");
        if (r.code !== 200) return 0;
        var at = r.body.indexOf("review-item");
        if (at < 0) return 0;
        var m = /class="rating(\d)"/.exec(r.body.slice(at, at + 4000));
        return m ? int(m[1], 0) : 0;
    }
    function lotField(fields, name) {
        var f = fields && fields.fields ? fields.fields : fields;
        if (!f || f[name] === undefined || f[name] === null) return "";
        var v = f[name];
        return typeof v === "object" ? String(v.value === undefined || v.value === null ? "" : v.value) : String(v);
    }
    // Названия лота (рус. и англ.) по его ID. В заказе FunPay номера лота нет, есть только название на языке покупателя,
    // поэтому привязку "по ID" сверяем через названия.
    var lotTitleCache = {};
    function lotTitles(lotId, fresh) {
        var id = String(lotId), hit = lotTitleCache[id];
        if (!fresh && hit && now() - hit[0] < 900) return hit[1];
        var f = null;
        try { f = fpt.lots.getFields(id); } catch (e) {}
        var titles = f ? [lotField(f, "fields[summary][ru]"), lotField(f, "fields[summary][en]")].filter(Boolean) : [];
        if (titles.length || !hit) lotTitleCache[id] = [now(), titles];
        return titles.length ? titles : (hit ? hit[1] : []);
    }
    // Подходит ли привязка (текст из названия лота или ID лота) к заказу
    function lotMatches(match, title, lotId) {
        var m = String(match || "").trim(), desc = norm(title);
        if (!m) return false;
        if (/^\d+$/.test(m)) {
            if (lotId && String(lotId) === m) return true;
            return lotTitles(m).some(function (t) { t = norm(t); return t.length > 2 && desc.indexOf(t) >= 0; });
        }
        return desc.indexOf(norm(m)) >= 0;
    }
    function seenOrder(orderId) {
        var done = load(DONE_KEY, []);   // [viprent] свой ключ: на Android хранилище общее для всех плагинов
        if (done.indexOf(String(orderId)) >= 0) return true;
        done.push(String(orderId));
        if (done.length > 500) done = done.slice(done.length - 500);
        save(DONE_KEY, done);
        return false;
    }

    // --- настройки на экране
    function T(text, o) { var t = { type: "Text", text: String(text) }; if (o) for (var k in o) t[k] = o[k]; return t; }
    function H(text) { return T(text, { bold: true, fontSize: 16 }); }
    function hint(text) { return T(text, { color: "#7A8699", fontSize: 12 }); }
    function Btn(text, onClick, flat, busy) {
        var b = { type: "Button", text: text, onClick: onClick };
        if (flat) b.style = "flat";
        if (busy) b.busyText = busy;
        return b;
    }
    function In(label, key, value, multi) {
        var v = value === null || value === undefined ? "" : String(value);
        if (!DESKTOP) v = v.replace(/\n/g, " ¶ ").replace(/"/g, "'").replace(/\\/g, "/");   // поле на Android не показывает переносы, кавычки и обратную черту
        fpt.ui.setState(key, v);
        return { type: "Input", label: label, stateKey: key, singleLine: !(multi && DESKTOP) };
    }
    function Sw(label, key, value, onChange) {
        fpt.ui.setState(key, value ? "true" : "false");
        var sw = { type: "Switch", stateKey: key };
        if (onChange) sw.onChange = onChange;
        if (DESKTOP) { sw.text = label; return sw; }
        return { type: "Row", children: [sw, T(label)] };
    }
    function gs(key) { var v = fpt.ui.getState(key); return v === null || v === undefined ? "" : String(v); }
    function gm(key) { var v = gs(key); return DESKTOP ? v : v.replace(/\s*¶\s*/g, "\n"); }   // многострочный текст
    function on(key) { return gs(key) === "true"; }
    function Row() { return { type: "Row", children: Array.prototype.slice.call(arguments) }; }
    function Card() { return { type: "Card", children: Array.prototype.slice.call(arguments) }; }
    var showRev = 0;
    function show(children) {
        var root = { type: "Column", children: children };
        if (!DESKTOP) {
            (function mark(n) {
                if (!n || typeof n !== "object") return;
                if (n.stateKey) n.stateKey = NS_UI + n.stateKey;
                (n.children || []).forEach(mark);
            })(root);
            // приложение перечитывает значения полей, только когда описание экрана изменилось
            root.children.push({ type: "Spacer", size: 0, rev: ++showRev });
        }
        fpt.ui.setSlot(SLOT, root);   // [viprent] SLOT = PLUGIN_SLOT_KEY (с запасным вариантом)
    }
    function toast(t) { try { fpt.app.toast(String(t)); } catch (e) {} }
    var NL_HINT = DESKTOP ? "" : "Перенос строки на телефоне обозначается знаком ¶";
    function tabs(list, current, fn) {
        var rows = [], row = [];
        list.forEach(function (t) {
            row.push(Btn((t[0] === current ? "• " : "") + t[1], fn + "('" + t[0] + "')", t[0] !== current));
            if (row.length === (DESKTOP ? 4 : 2)) { rows.push({ type: "Row", children: row }); row = []; }
        });
        if (row.length) rows.push({ type: "Row", children: row });
        return rows;
    }

    // ---------------------------------------------------------------- VIP Rent
    // Весь код плагина внутри main(): если запуск упадёт, в настройках будет видна ошибка, а не пустое окно.
    function bootError(where, e) {
        log("ошибка запуска (" + where + "): " + e);
        try { show([H("VIP Rent"), T("Ошибка запуска: " + e, { color: "#D9534F" }), hint("Пришлите этот текст и журнал плагина разработчику.")]); } catch (x) {}
    }
    function main() {
    // Цикл: оплата -> выдача ссылки -> таймер -> предупреждения -> окончание -> освобождение слота -> следующий из очереди.
    var CFG_KEY = "vr_config_v1", RENT_KEY = "vr_rentals_v1", QUEUE_KEY = "vr_queue_v1", HIST_KEY = "vr_history_v1";
    var UNITS = { min: 1, hour: 60, day: 1440 };
    var UNIT_NAMES = { min: "мин", hour: "ч", day: "сут" };
    var UNIT_ORDER = ["min", "hour", "day"];
    var CMD_PAUSE = 20;        // антиспам команд, секунд на чат
    var SEND_GAP = 1200;       // пауза между исходящими сообщениями, мс
    var SEND_TRIES = 3;        // попыток отправки одного сообщения

    var DEF_RULES = "📜 Правила: не передавайте ссылку третьим лицам, не используйте читы и не мешайте другим игрокам. По окончании аренды доступ закрывается.";
    var DEF_TPL = {
        welcome: "Здравствуйте, {buyer}! Спасибо за заказ #{order} 🙌\n🖥 Сервер: {server}\n🔗 Ссылка: {link}\n⏱ Срок: {duration} (до {until})\n\n{rules}\n\nКоманды: {prefix}время, {prefix}ссылка, {prefix}продлить, {prefix}помощь",
        granted: "🎉 {buyer}, ваша очередь подошла! Заказ #{order}.\n🖥 Сервер: {server}\n🔗 Ссылка: {link}\n⏱ Срок: {duration} (до {until})\n\n{rules}",
        extended: "✅ Аренда сервера {server} продлена на {duration}. Новое окончание: {until} (осталось {left}). Ссылка прежняя.",
        noSlot: "Извините, {buyer}, сейчас все серверы заняты 😔",
        queued: "Вы в очереди под номером {position}. Как только сервер освободится, я сразу пришлю ссылку. Срок аренды начнётся с момента выдачи.",
        refunded: "Деньги за заказ #{order} возвращены. Попробуйте, пожалуйста, чуть позже!",
        warn: "⏰ {buyer}, до конца аренды сервера {server} осталось {left} (до {until}). Чтобы продлить, оплатите лот ещё раз: {lot}",
        ended: "⌛ Аренда сервера {server} завершена. Спасибо, что выбрали нас! Будем рады отзыву 🙂",
        cancelled: "Заказ #{order} отменён, аренда сервера {server} завершена.",
        time: "⏱ До конца аренды сервера {server} осталось {left} (до {until}).",
        link: "🔗 Сервер {server}: {link}\nДействует до {until}.",
        notActive: "У вас сейчас нет активной аренды. Оформить её можно, оплатив лот.",
        inQueue: "Вы в очереди под номером {position}. Ссылку пришлю, как только сервер освободится.",
        extend: "Чтобы продлить аренду, оплатите лот ещё раз: {lot}\nВремя прибавится к текущей аренде, ссылка останется прежней.",
        help: "Команды:\n{prefix}время — сколько осталось\n{prefix}ссылка — прислать ссылку ещё раз\n{prefix}продлить — как продлить\n{prefix}правила — правила\n{prefix}помощь — этот список",
        bonus: "🎁 Спасибо за отзыв! К аренде добавлено {bonus}. Новое окончание: {until}.",
        blacklisted: "Извините, мы не можем выполнить этот заказ. Деньги будут возвращены.",
    };
    var TPL_LABELS = [
        ["welcome", "Приветствие и выдача ссылки"], ["granted", "Выдача из очереди"], ["extended", "Продление"],
        ["warn", "Предупреждение о конце"], ["ended", "Аренда завершена"], ["noSlot", "Нет свободных серверов"],
        ["queued", "Поставлен в очередь"], ["refunded", "Деньги возвращены"], ["cancelled", "Заказ отменён (возврат)"],
        ["time", "Команда «время»"], ["link", "Команда «ссылка»"], ["notActive", "Нет активной аренды"],
        ["inQueue", "Покупатель в очереди (на команды)"], ["extend", "Команда «продлить»"], ["help", "Команда «помощь»"],
        ["bonus", "Бонус за отзыв"], ["blacklisted", "Чёрный список"],
    ];

    // ---------------------------------------------------------------- данные
    function newId() { return Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }
    function cleanId(v) { return String(v === null || v === undefined ? "" : v).replace(/[^A-Za-z0-9_]/g, ""); }
    function parseWarnings(v) {
        var src = Array.isArray(v) ? v : String(v === null || v === undefined ? "" : v).split(/[,;\s]+/);
        var out = [];
        src.forEach(function (x) { var n = int(x, 0); if (n > 0 && n <= 10080 && out.indexOf(n) < 0) out.push(n); });
        return out.sort(function (a, b) { return b - a; });
    }
    function normServer(s) {
        if (!s || typeof s !== "object") return null;
        return {
            id: cleanId(s.id) || newId(),
            name: String(s.name || "Сервер").slice(0, 60),
            link: String(s.link || "").trim(),
            lotMatch: String(s.lotMatch || "").trim(),
            lotId: String(s.lotId || "").replace(/\D/g, ""),
            unit: UNITS[s.unit] ? s.unit : "hour",
            perUnit: Math.max(0, num(s.perUnit)),        // сколько единиц (мин/ч/сут) даёт 1 шт. заказа; 0 — количество не учитывать
            fixedMin: Math.max(0, int(s.fixedMin, 0)),   // фиксированный срок, минут; 0 — нет
            pricePerHour: Math.max(0, num(s.pricePerHour)),
            note: String(s.note || ""),
            enabled: s.enabled !== false,
            gameId: String(s.gameId || "").replace(/\D/g, ""),   // игра Roblox (place ID), если сервер найден автоматически
            vipId: String(s.vipId || "").replace(/\D/g, ""),     // ID приватки в Roblox
            auto: !!s.auto,
        };
    }
    function normGame(g) {
        if (!g || typeof g !== "object" || !/^\d+$/.test(String(g.id || ""))) return null;
        return {
            id: String(g.id), universeId: String(g.universeId || "").replace(/\D/g, ""), name: String(g.name || "Игра " + g.id).slice(0, 60),
            lotMatch: String(g.lotMatch || "").trim(), lotId: String(g.lotId || "").replace(/\D/g, ""),
            unit: UNITS[g.unit] ? g.unit : "hour", perUnit: num(g.perUnit) > 0 ? num(g.perUnit) : 1,
        };
    }
    function normCfg(c) {
        c = c && typeof c === "object" ? c : {};
        var out = {
            enabled: c.enabled !== false,
            defaultMin: clamp(int(c.defaultMin, 60), 1, 525600),
            warnings: c.warnings === undefined ? [30, 10] : parseWarnings(c.warnings),
            noSlot: c.noSlot === "refund" ? "refund" : "queue",
            autoLots: c.autoLots !== false,
            notifySeller: c.notifySeller !== false,
            bonusOn: !!c.bonusOn,
            bonusStars: clamp(int(c.bonusStars, 5), 1, 5),
            bonusMin: clamp(int(c.bonusMin, 30), 1, 10080),
            prefix: String(c.prefix || "!").replace(/\s/g, "").slice(0, 3) || "!",
            rules: typeof c.rules === "string" ? c.rules : DEF_RULES,
            blacklist: Array.isArray(c.blacklist) ? c.blacklist.map(function (x) { return String(x).trim(); }).filter(Boolean) : [],
            tpl: {}, servers: [],
            roblox: {
                cookie: c.roblox && typeof c.roblox.cookie === "string" ? c.roblox.cookie : "",
                id: String((c.roblox && c.roblox.id) || ""), name: String((c.roblox && c.roblox.name) || ""),
            },
            games: (Array.isArray(c.games) ? c.games : []).map(normGame).filter(Boolean),
            autoScan: c.autoScan !== false,
            scanMin: clamp(int(c.scanMin, 30), 5, 1440),
            autoLot: !!c.autoLot,
            lotTpl: String(c.lotTpl || "").replace(/\D/g, ""),
            lotTitle: typeof c.lotTitle === "string" && c.lotTitle ? c.lotTitle : "🔥 VIP сервер {game} | Аренда по часам | Мгновенная выдача",
            lotTitleEn: typeof c.lotTitleEn === "string" && c.lotTitleEn ? c.lotTitleEn : "🔥 VIP server {game} | Hourly rent | Instant delivery",
            lotPrice: Math.max(0, num(c.lotPrice)),
        };
        for (var k in DEF_TPL) out.tpl[k] = c.tpl && typeof c.tpl[k] === "string" ? c.tpl[k] : DEF_TPL[k];
        var ids = {};
        (Array.isArray(c.servers) ? c.servers : []).forEach(function (s) {
            var n = normServer(s);
            if (!n) return;
            if (ids[n.id]) n.id = newId();
            ids[n.id] = 1;
            out.servers.push(n);
        });
        return out;
    }
    function normRental(r) {
        if (!r || typeof r !== "object" || !r.serverId || !(num(r.end) > 0)) return null;
        r.orders = Array.isArray(r.orders) ? r.orders.map(String) : (r.order ? [String(r.order)] : []);
        r.warned = Array.isArray(r.warned) ? r.warned.map(Number) : [];
        r.bonus = Array.isArray(r.bonus) ? r.bonus.map(String) : [];
        r.start = num(r.start) || now();
        r.end = num(r.end);
        r.minutes = num(r.minutes);
        r.price = num(r.price);
        return r;
    }
    function normHist(h) {
        h = h && typeof h === "object" && !Array.isArray(h) ? h : {};
        return {
            since: num(h.since) || now(), count: int(h.count, 0), minutes: num(h.minutes), revenue: num(h.revenue), ext: int(h.ext, 0),
            days: h.days && typeof h.days === "object" ? h.days : {},
            buyers: h.buyers && typeof h.buyers === "object" ? h.buyers : {},
            busy: h.busy && typeof h.busy === "object" ? h.busy : {},
            list: Array.isArray(h.list) ? h.list.slice(0, 50) : [],
        };
    }

    var C = normCfg(load(CFG_KEY, null));
    var R = (function () { var a = load(RENT_KEY, []); return (Array.isArray(a) ? a : []).map(normRental).filter(Boolean); })();
    var Q = (function () { var a = load(QUEUE_KEY, []); return (Array.isArray(a) ? a : []).filter(function (q) { return q && q.order; }); })();
    var HS = normHist(load(HIST_KEY, null));

    function saveCfg() { save(CFG_KEY, C); }
    function saveR() { save(RENT_KEY, R); }
    function saveQ() { save(QUEUE_KEY, Q); }
    function saveH() { save(HIST_KEY, HS); }

    function findServer(id) { for (var i = 0; i < C.servers.length; i++) if (C.servers[i].id === id) return C.servers[i]; return null; }
    function rentalOf(serverId) { for (var i = 0; i < R.length; i++) if (R[i].serverId === serverId) return R[i]; return null; }
    function rentalById(id) { for (var i = 0; i < R.length; i++) if (R[i].id === id) return R[i]; return null; }
    function rentalByOrder(orderId) {
        orderId = String(orderId);
        for (var i = 0; i < R.length; i++) if (R[i].orders.indexOf(orderId) >= 0) return R[i];
        return null;
    }
    function lotUrl(s) { return s && s.lotId ? "https://funpay.com/lots/offer?id=" + s.lotId : "страница продавца на FunPay"; }

    // ---------------------------------------------------------------- форматирование
    function fmtMin(m) {
        m = Math.max(0, Math.round(m));
        if (m < 1) return "меньше минуты";
        var d = Math.floor(m / 1440); m -= d * 1440;
        var h = Math.floor(m / 60); m -= h * 60;
        var p = [];
        if (d) p.push(d + " д");
        if (h) p.push(h + " ч");
        if (m) p.push(m + " мин");
        return p.join(" ");
    }
    function fmtLeft(sec) { return sec <= 0 ? "0 мин" : fmtMin(Math.ceil(sec / 60)); }
    function round1(x) { return Math.round(x * 10) / 10; }
    function dayKey(ts) { var d = new Date(ts * 1000); return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()); }
    function vars(r, extra) {
        var s = findServer(r.serverId);
        var v = {
            buyer: r.buyer || "друг", server: r.server || (s && s.name) || "", link: (s && s.link) || r.link || "",
            until: when(r.end), left: fmtLeft(r.end - now()), hours: round1(r.minutes / 60), duration: fmtMin(r.minutes),
            order: r.order || "", rules: C.rules, lot: lotUrl(s), prefix: C.prefix,
        };
        if (extra) for (var k in extra) v[k] = extra[k];
        return v;
    }
    function sellerNotify(title, text) { if (C.notifySeller) notify(title, text); else log(title + (text ? ": " + text : "")); }

    // ---------------------------------------------------------------- исходящие: очередь с паузой и повторами
    var outbox = [], lastSend = 0;
    function queueMsg(chatId, text) {
        if (!chatId || !text) { if (text) log("нет чата для сообщения: " + String(text).slice(0, 60)); return; }
        outbox.push({ chatId: String(chatId), text: String(text), tries: 0, at: 0 });
    }
    function flushOut() {
        var t = Date.now();
        if (!outbox.length || t - lastSend < SEND_GAP) return;
        for (var i = 0; i < outbox.length; i++) {
            var m = outbox[i];
            if (m.at > t) continue;
            lastSend = t;
            if (sendTo(m.chatId, m.text)) { outbox.splice(i, 1); return; }
            m.tries++;
            if (m.tries >= SEND_TRIES) {
                outbox.splice(i, 1);
                sellerNotify("⚠️ VIP Rent: сообщение не доставлено", "Чат " + m.chatId + ": " + m.text.slice(0, 80));
            } else {
                m.at = t + 3000;
            }
            return;
        }
    }

    // отложенные действия (повтор чтения заказа, повторная проверка отзыва)
    var laterList = [];
    function later(sec, fn) { laterList.push({ at: now() + sec, fn: fn }); }
    function runLater(t) {
        var due = laterList.filter(function (x) { return x.at <= t; });
        if (!due.length) return;
        laterList = laterList.filter(function (x) { return x.at > t; });
        due.forEach(function (x) { try { x.fn(); } catch (e) { log("ошибка отложенного действия: " + e); } });
    }

    // ---------------------------------------------------------------- лоты: выключаем, когда свободных серверов не осталось
    var lotState = {};
    function syncLots() {
        if (!C.autoLots || !C.enabled) return;
        var groups = {};
        C.servers.forEach(function (s) {
            if (!s.lotId) return;
            if (!groups[s.lotId]) groups[s.lotId] = false;
            if (s.enabled && !rentalOf(s.id)) groups[s.lotId] = true;
        });
        for (var lotId in groups) {
            var want = groups[lotId];
            if (lotState[lotId] === want) continue;
            if (lotActive(lotId, want)) { lotState[lotId] = want; log("лот " + lotId + (want ? " включён" : " выключен")); }
            else log("не удалось переключить лот " + lotId + lastErr());
        }
    }

    // ---------------------------------------------------------------- подбор сервера и срока
    function matchServers(title, lotId) {
        return C.servers.filter(function (s) {
            var m = s.lotMatch || s.lotId;
            try { return !!m && lotMatches(m, title, lotId); } catch (e) { return false; }
        });
    }
    function rentMinutes(s, amount) {
        amount = Math.max(1, int(amount, 1));
        if (s && s.perUnit > 0) return Math.max(1, Math.round(amount * s.perUnit * UNITS[s.unit]));   // 1) количество × единица
        if (s && s.fixedMin > 0) return s.fixedMin;                                                    // 2) фиксированный срок
        return C.defaultMin;                                                                            // 3) срок по умолчанию
    }
    function samePerson(a, b) {
        if (a.buyerId && b.buyerId && String(a.buyerId) === String(b.buyerId)) return true;
        if (a.chatId && b.chatId && String(a.chatId) === String(b.chatId)) return true;
        return !!a.buyer && !!b.buyer && norm(a.buyer) === norm(b.buyer);
    }
    function isBlacklisted(p) {
        var n = norm(p.buyer), id = String(p.buyerId || "");
        return C.blacklist.some(function (x) { x = norm(x); return !!x && (x === n || (id && x === id)); });
    }
    // предупреждения, которые уже «прошли» при таком остатке, сразу считаем отправленными
    function armWarnings(r) {
        var left = r.end - now();
        r.warned = C.warnings.filter(function (w) { return w * 60 >= left; });
    }

    // ---------------------------------------------------------------- старт, продление, окончание аренды
    function startRental(s, p, fromQueue) {
        var t = now();
        var r = {
            id: newId(), serverId: s.id, server: s.name, link: s.link, order: p.order, orders: p.orders.slice(),
            buyer: p.buyer, buyerId: p.buyerId, chatId: p.chatId, start: t, end: t + p.minutes * 60,
            minutes: p.minutes, price: p.price, warned: [], bonus: [], title: p.title || "",
        };
        armWarnings(r);
        R.push(r);
        saveR();
        HS.count++; HS.minutes += r.minutes; HS.revenue += r.price;
        var dk = dayKey(t); HS.days[dk] = (HS.days[dk] || 0) + 1;
        trimDays();
        if (r.buyer) HS.buyers[r.buyer] = (HS.buyers[r.buyer] || 0) + 1;
        trimBuyers();
        saveH();
        queueMsg(r.chatId, fill(C.tpl[fromQueue ? "granted" : "welcome"], vars(r)));
        sellerNotify("🔑 Новая аренда", r.buyer + " → " + s.name + " на " + fmtMin(r.minutes) + " (заказ #" + r.order + ")");
        log("аренда " + r.id + ": " + r.buyer + " → " + s.name + " до " + when(r.end));
        syncLots();
        refresh();
        return r;
    }
    function extendRental(r, minutes, price, orderId, silentBuyer) {
        r.end += minutes * 60;
        r.minutes += minutes;
        r.price += price || 0;
        if (orderId && r.orders.indexOf(String(orderId)) < 0) r.orders.push(String(orderId));
        var left = r.end - now();
        r.warned = r.warned.filter(function (w) { return w * 60 >= left; });   // снова «взводим» предупреждения
        saveR();
        HS.minutes += minutes; HS.revenue += price || 0;
        if (orderId) HS.ext++;
        saveH();
        if (!silentBuyer) queueMsg(r.chatId, fill(C.tpl.extended, vars(r, { duration: fmtMin(minutes) })));
        refresh();
    }
    // reason: "time" — время вышло, "manual" — вручную, "refund" — возврат денег
    function endRental(r, reason) {
        var i = R.indexOf(r);
        if (i < 0) return;
        R.splice(i, 1);
        saveR();
        var t = now();
        HS.busy[r.serverId] = (HS.busy[r.serverId] || 0) + Math.max(0, Math.min(t, r.end) - r.start);
        HS.list.unshift({ b: r.buyer, s: r.server, m: r.minutes, p: r.price, t: r.start, e: t, o: r.order, why: reason });
        if (HS.list.length > 50) HS.list.length = 50;
        saveH();
        queueMsg(r.chatId, fill(C.tpl[reason === "refund" ? "cancelled" : "ended"], vars(r)));
        sellerNotify(reason === "refund" ? "↩️ Аренда отменена" : "⌛ Аренда завершена", r.buyer + " · " + r.server + " · заказ #" + r.order);
        log("аренда " + r.id + " завершена (" + reason + ")");
        processQueue();
        syncLots();
        refresh();
    }
    function trimDays() {
        var keys = Object.keys(HS.days).sort();
        while (keys.length > 40) delete HS.days[keys.shift()];
    }
    function trimBuyers() {
        var keys = Object.keys(HS.buyers);
        if (keys.length <= 200) return;
        keys.sort(function (a, b) { return HS.buyers[a] - HS.buyers[b]; }).slice(0, keys.length - 200).forEach(function (k) { delete HS.buyers[k]; });
    }

    // ---------------------------------------------------------------- очередь
    function queueMinutes(q, s) {
        var sum = 0;
        (q.amounts || [1]).forEach(function (a) { sum += rentMinutes(s, a); });
        return sum;
    }
    function processQueue() {
        if (!C.enabled) return;   // выключенный плагин новых аренд не выдаёт
        var changed = false;
        for (var i = 0; i < Q.length; i++) {
            var q = Q[i];
            var free = matchServers(q.title, q.lotId).filter(function (s) { return s.enabled && !rentalOf(s.id); })[0];
            if (!free) continue;
            Q.splice(i, 1); i--; changed = true;
            saveQ();
            startRental(free, {
                order: q.order, orders: q.orders || [q.order], buyer: q.buyer, buyerId: q.buyerId, chatId: q.chatId,
                minutes: queueMinutes(q, free), price: num(q.price), title: q.title,
            }, true);
        }
        if (changed) { saveQ(); refresh(); }
    }
    function queuePos(p) {
        for (var i = 0; i < Q.length; i++) if (samePerson(Q[i], p)) return i + 1;
        return 0;
    }

    // ---------------------------------------------------------------- новый заказ
    function handleOrder(e, attempt) {
        attempt = attempt || 0;
        if (!C.enabled) return;
        var id = String(e.orderId).replace(/^#/, "");
        var o = orderInfo(id, e.text);
        if (!o) {
            // приложение не отдало заказ: пробуем ещё несколько раз
            if (attempt < 5) later(15, function () { handleOrder(e, attempt + 1); });
            else sellerNotify("⚠️ VIP Rent: не прочитан заказ", "#" + id + " — проверьте вручную");
            return;
        }
        if (o.iAmBuyer) return;
        if (/возврат|refund/i.test(o.status)) return;
        var cands = matchServers(o.title, o.lotId);
        if (!cands.length) return;               // заказ не по нашим лотам
        if (seenOrder(o.id)) return;             // антидубль

        var p = {
            order: o.id, orders: [o.id], buyer: o.buyerName || String(e.buyerName || ""), buyerId: o.buyerId,
            chatId: o.chatId || String(e.chatId || ""), title: o.title, lotId: o.lotId, amount: o.amount, price: o.price,
        };

        // чёрный список: возврат и сообщение
        if (isBlacklisted(p)) {
            queueMsg(p.chatId, fill(C.tpl.blacklisted, { buyer: p.buyer, order: p.order }));
            var okB = refundOrder(p.order);
            sellerNotify(okB ? "🚫 Возврат: чёрный список" : "⚠️ Не удалось вернуть деньги (чёрный список)", p.buyer + " · заказ #" + p.order + lastErr());
            return;
        }

        // автопродление: тот же покупатель, тот же лот, аренда ещё идёт
        var active = R.filter(function (r) {
            return samePerson(r, p) && cands.some(function (s) { return s.id === r.serverId; });
        })[0];
        if (active) {
            var add = rentMinutes(findServer(active.serverId), p.amount);
            var pph = (findServer(active.serverId) || {}).pricePerHour || 0;
            var priceA = p.price || round1(add / 60 * pph);
            extendRental(active, add, priceA, p.order);
            sellerNotify("➕ Продление аренды", p.buyer + " · " + active.server + " +" + fmtMin(add) + " до " + when(active.end));
            return;
        }

        // уже стоит в очереди: докидываем время к будущей аренде
        for (var qi = 0; qi < Q.length; qi++) {
            var q = Q[qi];
            if (samePerson(q, p) && matchServers(q.title, q.lotId).some(function (s) { return cands.indexOf(s) >= 0; })) {
                q.orders.push(p.order); q.amounts.push(p.amount); q.price = num(q.price) + p.price;
                saveQ();
                queueMsg(p.chatId, fill(C.tpl.inQueue, { buyer: p.buyer, position: qi + 1, order: p.order, prefix: C.prefix }));
                refresh();
                return;
            }
        }

        var free = cands.filter(function (s) { return s.enabled && !rentalOf(s.id); })[0];
        if (free) {
            var mins = rentMinutes(free, p.amount);
            p.minutes = mins;
            if (!p.price && free.pricePerHour) p.price = round1(mins / 60 * free.pricePerHour);
            startRental(free, p, false);
            return;
        }

        // свободных нет: очередь или автовозврат
        var v = { buyer: p.buyer, order: p.order, prefix: C.prefix };
        if (C.noSlot === "queue") {
            Q.push({
                order: p.order, orders: [p.order], amounts: [p.amount], buyer: p.buyer, buyerId: p.buyerId, chatId: p.chatId,
                title: p.title, lotId: p.lotId, price: p.price, t: now(),
            });
            saveQ();
            v.position = Q.length;
            queueMsg(p.chatId, fill(C.tpl.noSlot, v) + "\n" + fill(C.tpl.queued, v));
            sellerNotify("⏳ Нет свободных серверов", p.buyer + " в очереди №" + Q.length + " (заказ #" + p.order + ")");
        } else {
            var ok = refundOrder(p.order);
            queueMsg(p.chatId, fill(C.tpl.noSlot, v) + (ok ? "\n" + fill(C.tpl.refunded, v) : ""));
            sellerNotify(ok ? "↩️ Возврат: нет свободных серверов" : "⚠️ Нет серверов и возврат не прошёл", p.buyer + " · заказ #" + p.order + (ok ? "" : lastErr()));
        }
        refresh();
    }

    // ---------------------------------------------------------------- системные сообщения FunPay: возврат и отзыв
    function onRefund(orderId) {
        var r = rentalByOrder(orderId);
        if (r) {
            if (r.orders.length > 1) {
                // вернули деньги только за одно продление: убираем заказ, аренда остаётся
                r.orders.splice(r.orders.indexOf(String(orderId)), 1);
                if (r.order === String(orderId)) r.order = r.orders[0];
                saveR();
                sellerNotify("↩️ Возврат по продлению", "Заказ #" + orderId + " (" + r.buyer + "). Срок аренды не менялся, поправьте вручную при необходимости.");
            } else {
                endRental(r, "refund");
            }
            return;
        }
        for (var i = 0; i < Q.length; i++) {
            if ((Q[i].orders || [Q[i].order]).indexOf(String(orderId)) >= 0) {
                var q = Q.splice(i, 1)[0];
                saveQ();
                sellerNotify("↩️ Возврат: убран из очереди", q.buyer + " · заказ #" + orderId);
                refresh();
                return;
            }
        }
    }
    function onReview(orderId, attempt) {
        attempt = attempt || 0;
        if (!C.bonusOn) return;
        var r = rentalByOrder(orderId);
        if (!r || r.bonus.indexOf(String(orderId)) >= 0) return;
        var stars = 0;
        try { stars = reviewStars(orderId); } catch (e) {}
        if (!stars && attempt < 2) { later(30, function () { onReview(orderId, attempt + 1); }); return; }   // отзыв мог ещё не подгрузиться
        if (stars < C.bonusStars) return;
        r = rentalByOrder(orderId);
        if (!r || r.bonus.indexOf(String(orderId)) >= 0) return;
        r.bonus.push(String(orderId));
        extendRental(r, C.bonusMin, 0, null, true);
        queueMsg(r.chatId, fill(C.tpl.bonus, vars(r, { bonus: fmtMin(C.bonusMin) })));
        sellerNotify("🎁 Бонус за отзыв", r.buyer + " · " + stars + "★ · +" + fmtMin(C.bonusMin));
    }
    function handleSystem(m) {
        var om = /#([A-Za-z0-9]{6,12})/.exec(m.text);
        if (!om) return;
        if (/вернул деньги покупателю|has refunded|повернув гроші/i.test(m.text)) onRefund(om[1]);
        else if (/написал отзыв к заказу|изменил отзыв к заказу|has given feedback|has edited their feedback|написав відгук/i.test(m.text)) onReview(om[1]);
    }

    // ---------------------------------------------------------------- команды покупателя
    var lastCmd = {};
    var CMDS = {
        "время": "time", "time": "time", "ссылка": "link", "link": "link", "продлить": "extend", "extend": "extend",
        "правила": "rules", "rules": "rules", "помощь": "help", "help": "help", "команды": "help",
    };
    function handleCommand(m) {
        var text = String(m.text || "").trim(), pre = C.prefix.toLowerCase();
        if (text.toLowerCase().indexOf(pre) !== 0) return;
        var act = CMDS[norm(text.slice(pre.length)).split(" ")[0]];
        if (!act || !m.chatId) return;
        var t = now();
        if (lastCmd[m.chatId] && t - lastCmd[m.chatId] < CMD_PAUSE) return;   // антиспам
        lastCmd[m.chatId] = t;
        var who = { chatId: m.chatId, buyer: m.name, buyerId: "" };
        var r = R.filter(function (x) { return x.chatId ? x.chatId === m.chatId : samePerson(x, who); })[0];
        var base = { buyer: m.name || "друг", prefix: C.prefix, rules: C.rules, lot: lotUrl(r ? findServer(r.serverId) : C.servers.filter(function (s) { return s.lotId; })[0]) };
        var reply;
        if (act === "help") reply = fill(C.tpl.help, base);
        else if (act === "rules") reply = C.rules;
        else if (act === "extend") reply = fill(C.tpl.extend, r ? vars(r) : base);
        else if (r) reply = fill(C.tpl[act === "time" ? "time" : "link"], vars(r));
        else {
            var pos = queuePos(who);
            base.position = pos;
            reply = fill(C.tpl[pos ? "inQueue" : "notActive"], base);
        }
        queueMsg(m.chatId, reply);
    }


    // ---------------------------------------------------------------- Roblox: вход по куке, игры по ID, поиск своих приваток
    // Кука хранится только в хранилище плагина и уходит только на *.roblox.com.
    // На Android приложение не пропускает свой заголовок Cookie к сторонним сайтам, поэтому вход работает только на компьютере.
    var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    var scanState = { last: 0, text: "", busy: false };
    function cleanCookie(c) { return String(c || "").trim().replace(/^\.ROBLOSECURITY=/i, "").replace(/;.*$/, "").trim(); }
    function rbxHeaders(auth, extra) {
        var h = { "User-Agent": UA, "Accept": "application/json" };
        if (auth && C.roblox.cookie) h.Cookie = ".ROBLOSECURITY=" + C.roblox.cookie;
        for (var k in (extra || {})) h[k] = extra[k];
        return h;
    }
    function rbxGet(url, auth) { return http("GET", url, null, rbxHeaders(auth)); }
    function rbxErr(r) {
        if (r.code === 401) return "Roblox не принял куку (вход устарел или кука неверная)" + (DESKTOP ? "" : ". На Android приложение не передаёт куки сторонним сайтам — войдите через FunPay Tools для компьютера");
        if (r.code === 429) return "Roblox просит подождать (слишком много запросов)";
        return r.code ? "Roblox ответил " + r.code : "нет связи с Roblox" + (r.error ? " (" + r.error + ")" : "");
    }
    function robloxWho(cookie) {
        var r = http("GET", "https://users.roblox.com/v1/users/authenticated", null,
            { "User-Agent": UA, "Accept": "application/json", "Cookie": ".ROBLOSECURITY=" + cleanCookie(cookie) });
        if (r.code === 200 && r.json && r.json.id) return { id: String(r.json.id), name: String(r.json.name || r.json.displayName || "") };
        return { error: rbxErr(r) };
    }
    // ID игры: число из ссылки roblox.com/games/123456/... (place ID). Принимаем и саму ссылку.
    function parsePlaceId(v) {
        var s = String(v || "").trim(), m = /games\/(\d+)/.exec(s) || /placeId=(\d+)/i.exec(s);
        if (m) return m[1];
        return /^\d+$/.test(s) ? s : "";
    }
    function gameInfo(placeId) {
        var u = rbxGet("https://apis.roblox.com/universes/v1/places/" + placeId + "/universe", false);
        var uni = u.json && u.json.universeId;
        if (!uni) return { error: u.code === 200 || u.code === 404 ? "игра с таким ID не найдена" : rbxErr(u) };
        var g = rbxGet("https://games.roblox.com/v1/games?universeIds=" + uni, false);
        var d = g.json && g.json.data && g.json.data[0];
        return { placeId: String(placeId), universeId: String(uni), name: String((d && d.name) || ("Игра " + placeId)) };
    }
    function gameById(id) { for (var i = 0; i < C.games.length; i++) if (C.games[i].id === String(id)) return C.games[i]; return null; }
    function gameOfServer(s) {
        for (var i = 0; i < C.games.length; i++) {
            var g = C.games[i];
            if ((s.placeId && s.placeId === g.id) || (s.universeId && g.universeId && s.universeId === g.universeId)) return g;
        }
        return null;
    }
    function vipInfo(id) {
        var r = rbxGet("https://games.roblox.com/v1/vip-servers/" + id, true);
        return r.code === 200 && r.json ? r.json : null;
    }
    function linkOf(info) {
        if (!info) return "";
        if (typeof info.link === "string" && /^http/.test(info.link)) return info.link;
        if (info.link && typeof info.link === "object") {
            var keys = ["shareLink", "url", "href"];
            for (var i = 0; i < keys.length; i++) if (typeof info.link[keys[i]] === "string") return info.link[keys[i]];
        }
        var code = info.joinCode || info.linkCode;
        return code ? "https://www.roblox.com/share?code=" + code + "&type=Server" : "";
    }
    // Все свои приватные серверы: сначала общий список «мои приватки», если он недоступен — по каждой игре отдельно.
    function myPrivateServers() {
        var out = [], cursor = "", r;
        for (var page = 0; page < 10; page++) {
            r = rbxGet("https://games.roblox.com/v1/private-servers/my-private-servers?privateServersTab=MyPrivateServers&itemsPerPage=100" +
                (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), true);
            if (r.code !== 200 || !r.json) break;
            (r.json.data || []).forEach(function (s) {
                var id = s.privateServerId || s.vipServerId || s.id;
                if (!id) return;
                out.push({ id: String(id), name: String(s.name || ""), placeId: String(s.placeId || (s.place && s.place.id) || ""),
                    universeId: String(s.universeId || ""), active: s.active !== false });
            });
            cursor = r.json.nextPageCursor;
            if (!cursor) break;
        }
        if (r && r.code === 401) return { error: rbxErr(r) };
        if (out.length) return { list: out };
        // запасной путь: приватки каждой игры, где владелец — вы
        var err = "";
        C.games.forEach(function (g) {
            var cur = "";
            for (var p = 0; p < 5; p++) {
                var q = rbxGet("https://games.roblox.com/v1/games/" + g.id + "/private-servers?limit=100" + (cur ? "&cursor=" + encodeURIComponent(cur) : ""), true);
                if (q.code !== 200 || !q.json) { err = rbxErr(q); break; }
                (q.json.data || []).forEach(function (s) {
                    var owner = s.owner && String(s.owner.id || "");
                    if (owner && owner !== C.roblox.id) return;
                    if (s.vipServerId) out.push({ id: String(s.vipServerId), name: String(s.name || ""), placeId: g.id, universeId: g.universeId, active: true });
                });
                cur = q.json.nextPageCursor;
                if (!cur) break;
            }
        });
        return out.length || !err ? { list: out } : { error: err };
    }
    // Поиск приваток: новые серверы добавляются сами, выключенные в Roblox — выключаются у нас.
    function scanServers() {
        if (!C.roblox.cookie) return { error: "сначала войдите в Roblox по куке" };
        if (!C.games.length) return { error: "добавьте хотя бы одну игру по ID" };
        var res = myPrivateServers();
        if (res.error) return res;
        var added = 0, changed = 0, nolink = 0, newGames = {};
        res.list.forEach(function (ps) {
            var g = gameOfServer(ps);
            if (!g) return;                       // приватка от игры, которую вы не добавили
            var s = C.servers.filter(function (x) { return x.vipId === ps.id; })[0];
            if (s) {
                if (s.auto && s.enabled !== ps.active && !rentalOf(s.id)) { s.enabled = ps.active; changed++; }
                return;
            }
            if (!ps.active) return;
            var link = linkOf(vipInfo(ps.id));
            if (!link) { nolink++; log("у приватки " + ps.id + " нет ссылки: создайте ссылку в настройках сервера на roblox.com"); return; }
            var n = C.servers.filter(function (x) { return x.gameId === g.id; }).length + 1;
            C.servers.push(normServer({
                id: newId(), name: (g.name + " #" + n + (ps.name ? " · " + ps.name : "")).slice(0, 60), link: link,
                lotMatch: g.lotId || g.lotMatch, lotId: g.lotId, unit: g.unit, perUnit: g.perUnit, fixedMin: 0,
                gameId: g.id, vipId: ps.id, auto: true, enabled: true,
            }));
            newGames[g.id] = 1;
            added++;
        });
        if (added || changed) saveCfg();
        // автодобавление лота для игр, у которых его ещё нет
        var lotsMade = 0;
        if (C.autoLot) Object.keys(newGames).forEach(function (gid) {
            var g = gameById(gid);
            if (g && !g.lotId && C.lotTpl) { var lr = createLot(g); if (lr.ok) lotsMade++; }
        });
        if (added || changed) { processQueue(); syncLots(); }
        var text = "найдено приваток: " + res.list.length + ", добавлено: " + added + (changed ? ", обновлено: " + changed : "") +
            (nolink ? ", без ссылки: " + nolink : "") + (lotsMade ? ", создано лотов: " + lotsMade : "");
        if (added) sellerNotify("🔎 VIP Rent: новые приватки", text);
        return { ok: true, text: text };
    }
    function runScan(manual) {
        if (scanState.busy) return;
        scanState.busy = true;
        try {
            var r = scanServers();
            scanState.last = now();
            scanState.text = r.error ? "Ошибка: " + r.error : r.text;
            log("поиск приваток: " + scanState.text);
            if (manual) toast(r.error ? r.error : "Готово: " + r.text);
        } catch (e) {
            scanState.text = "Ошибка: " + e;
        } finally { scanState.busy = false; }
    }

    // ---------------------------------------------------------------- автодобавление лотов: копия лота-образца под каждую игру
    function myLots() { try { var l = fpt.lots.getMy(); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
    function lotIdOf(l) { return String((l && (l.id || l.offerId || l.lotId)) || ""); }
    function createLot(g) {
        var tpl = String(C.lotTpl || "").replace(/\D/g, "");
        if (!tpl) return { error: "укажите ID лота-образца" };
        var before = myLots(), known = {};
        before.forEach(function (l) { known[lotIdOf(l)] = 1; });
        var src = before.filter(function (l) { return lotIdOf(l) === tpl; })[0];
        var node = String((src && (src.node || src.nodeId)) || "");
        if (!node) return { error: "лот-образец " + tpl + " не найден среди ваших лотов" };
        var res = null;
        try { res = fpt.lots.copy(tpl, node); } catch (e) { return { error: "копирование не удалось: " + e }; }
        if (res === false || res === null) return { error: "FunPay не скопировал лот" + lastErr() };
        var nid = res && typeof res === "object" ? lotIdOf(res) : "";
        if (!nid) {
            var fresh = myLots().map(lotIdOf).filter(function (id) { return id && !known[id]; });
            fresh.sort(function (a, b) { return Number(b) - Number(a); });
            nid = fresh[0] || "";
        }
        if (!nid) return { error: "лот скопирован, но не удалось найти его номер — привяжите вручную" };
        var vars0 = { game: g.name };
        var titled = false;
        if (typeof fpt.lots.save === "function") {
            var fields = { "fields[summary][ru]": fill(C.lotTitle, vars0), "fields[summary][en]": fill(C.lotTitleEn, vars0), "active": true };
            if (C.lotPrice > 0) fields.price = String(C.lotPrice);
            try { titled = fpt.lots.save(nid, fields) !== false; } catch (e) { titled = false; }
        } else if (C.lotPrice > 0) {
            try { fpt.lots.changePrice(nid, String(C.lotPrice)); } catch (e) {}
        }
        g.lotId = nid;
        applyGameBinding(g);
        saveCfg();
        try { lotTitles(nid, true); } catch (e) {}
        lotState = {};
        syncLots();
        sellerNotify("🆕 Лот создан", g.name + " → лот " + nid + (titled ? "" : " (название не изменено: поменяйте его вручную, иначе лот совпадёт с образцом)"));
        return { ok: true, id: nid, titled: titled };
    }
    // привязку игры (лот) получают все её автоматически найденные серверы
    function applyGameBinding(g) {
        C.servers.forEach(function (s) {
            if (s.gameId !== g.id) return;
            s.lotId = g.lotId;
            s.lotMatch = g.lotId || g.lotMatch;
            s.unit = g.unit;
            s.perUnit = g.perUnit;
        });
    }

    // ---------------------------------------------------------------- таймер
    var busy = false, lastQueueCheck = 0, lastLotSync = 0, bootAt = now();
    function checkRentals(t) {
        R.slice().forEach(function (r) {
            var left = r.end - t;
            if (left <= 0) { endRental(r, "time"); return; }
            var due = C.warnings.filter(function (w) { return left <= w * 60 && r.warned.indexOf(w) < 0; });
            if (!due.length) return;
            due.forEach(function (w) { r.warned.push(w); });   // при пропуске (перезапуск) шлём одно предупреждение, а не все сразу
            saveR();
            queueMsg(r.chatId, fill(C.tpl.warn, vars(r)));
        });
    }
    function tick() {
        if (busy) return;
        busy = true;
        try {
            var t = now();
            runLater(t);
            checkRentals(t);   // работает и при выключенном плагине: начатые аренды должны закончиться вовремя
            if (C.enabled && Q.length && t - lastQueueCheck >= 10) { lastQueueCheck = t; processQueue(); }
            // автопоиск приваток (первый — через минуту после запуска)
            if (C.autoScan && C.roblox.cookie && C.games.length && t - (scanState.last || bootAt - C.scanMin * 60 + 60) >= C.scanMin * 60) runScan(false);
            if (t - lastLotSync >= 60) { lastLotSync = t; syncLots(); }
            flushOut();
        } catch (e) {
            log("ошибка таймера: " + e);
        } finally {
            busy = false;
        }
    }

    // ---------------------------------------------------------------- события
    try {
        onOrder(function (e) { try { handleOrder(e); } catch (x) { log("ошибка заказа: " + x); } });
    } catch (e) { log("не удалось подписаться на заказы: " + e); }
    try {
        fpt.on("onNewMessage", function (raw) {
            try {
                var m = msgInfo(raw);
                if (m.system) { handleSystem(m); return; }
                if (!C.enabled || m.mine) return;
                if (String(m.text).trim().toLowerCase().indexOf(C.prefix.toLowerCase()) !== 0) return;
                m = fullMsg(m);   // на Android уточняем, что сообщение действительно от покупателя
                if (m.mine || m.system) return;
                handleCommand(m);
            } catch (x) { log("ошибка сообщения: " + x); }
        });
    } catch (e) { log("не удалось подписаться на сообщения: " + e); }

    // ---------------------------------------------------------------- экран настроек
    var tab = "rent", view = "main", editId = null, formUnit = "hour";
    var TABS = [["rent", "Аренды"], ["srv", "Серверы"], ["rbx", "Roblox"], ["tpl", "Шаблоны"], ["set", "Настройки"], ["stat", "Статистика"]];
    function refresh() { try { if (tab === "rent" && view === "main") render(); } catch (e) {} }
    function safe(fn) {
        return function () {
            try { return fn.apply(null, arguments); } catch (e) { log("ошибка интерфейса: " + e); toast("Ошибка: " + e); }
        };
    }
    function setStates(obj) { for (var k in obj) { try { fpt.ui.setState(k, String(obj[k])); } catch (e) {} } }
    function packJson(s) { return DESKTOP ? s : s.replace(/~/g, "~~").replace(/"/g, "~q").replace(/\\/g, "~b"); }
    function unpackJson(s) {
        s = String(s || "").trim();
        if (!s) return null;
        try { return JSON.parse(s); } catch (e) {}
        var u = s.replace(/~(~|q|b)/g, function (m0, c) { return c === "q" ? '"' : c === "b" ? "\\" : "~"; });
        try { return JSON.parse(u); } catch (e2) {}
        return null;
    }
    function serverRule(s) {
        if (s.perUnit > 0) return s.perUnit + " " + UNIT_NAMES[s.unit] + " за 1 шт.";
        if (s.fixedMin > 0) return "фикс. " + fmtMin(s.fixedMin);
        return "по умолчанию " + fmtMin(C.defaultMin);
    }

    function render() {
        try { renderInner(); } catch (e) {
            log("ошибка интерфейса: " + e);
            show([H("VIP Rent"), T("Ошибка интерфейса: " + e, { color: "#D9534F" }), Btn("Открыть «Аренды»", "window.vrTab('rent')", true)]);
        }
    }
    function renderInner() {
        var kids = [H("VIP Rent")];
        if (view === "edit") return renderEdit(kids);
        if (view === "game") return renderGameEdit(kids);
        kids = kids.concat(tabs(TABS, tab, "window.vrTab"));
        if (tab === "rent") renderRent(kids);
        else if (tab === "srv") renderServers(kids);
        else if (tab === "rbx") renderRoblox(kids);
        else if (tab === "tpl") renderTpl(kids);
        else if (tab === "set") renderSettings(kids);
        else renderStats(kids);
        show(kids);
    }

    function renderRent(kids) {
        var free = C.servers.filter(function (s) { return s.enabled && !rentalOf(s.id); }).length;
        kids.push(hint((C.enabled ? "Плагин включён" : "Плагин выключен: новые заказы не обрабатываются") +
            " · свободно " + free + " из " + C.servers.filter(function (s) { return s.enabled; }).length));
        kids.push(T("Активные аренды (" + R.length + ")", { bold: true }));
        if (!R.length) kids.push(hint("Сейчас никто не арендует. Когда покупатель оплатит лот, аренда появится здесь."));
        else kids.push(In("Текст для «Написать покупателю»", "m_text", gs("m_text"), true));
        R.slice().sort(function (a, b) { return a.end - b.end; }).forEach(function (r) {
            kids.push(Card(
                T(r.server + " · " + (r.buyer || "покупатель"), { bold: true }),
                T("Осталось " + fmtLeft(r.end - now()) + " · до " + when(r.end)),
                hint("Заказы: #" + r.orders.join(", #") + " · " + round1(r.price) + " ₽ · всего " + fmtMin(r.minutes)),
                Row(Btn("+30 мин", "window.vrAddTime('" + r.id + "',30)", true), Btn("+1 час", "window.vrAddTime('" + r.id + "',60)", true)),
                Row(Btn("Напоминание", "window.vrRemind('" + r.id + "')", true), Btn("Написать", "window.vrMsg('" + r.id + "')", true)),
                Btn("Завершить сейчас", "window.vrEnd('" + r.id + "')", true)
            ));
        });
        kids.push({ type: "Divider" });
        kids.push(T("Очередь (" + Q.length + ")", { bold: true }));
        if (!Q.length) kids.push(hint(C.noSlot === "queue" ? "Очередь пуста." : "Очередь выключена: когда нет свободных серверов, деньги возвращаются автоматически."));
        Q.forEach(function (q, i) {
            kids.push(Card(
                T((i + 1) + ". " + (q.buyer || "покупатель") + " · заказ #" + q.order, { bold: true }),
                hint("Ждёт с " + when(q.t) + " · " + (q.title || "").slice(0, 60)),
                Row(Btn("Убрать", "window.vrQDel(" + i + ",0)", true), Btn("Убрать и вернуть деньги", "window.vrQDel(" + i + ",1)", true))
            ));
        });
        kids.push(Btn("Обновить", "window.vrTab('rent')", true));
    }

    function renderServers(kids) {
        kids.push(hint("Один сервер = один арендатор. Если к одному лоту привязано несколько серверов, выдаётся первый свободный."));
        if (!C.servers.length) kids.push(hint("Серверов пока нет. Добавьте первый: название, VIP-ссылку и привязку к лоту."));
        C.servers.forEach(function (s, i) {
            var r = rentalOf(s.id);
            var st = !s.enabled ? "выключен" : r ? "занят (" + r.buyer + ", ещё " + fmtLeft(r.end - now()) + ")" : "свободен";
            kids.push(Card(
                T(s.name + " · " + st, { bold: true }),
                hint("Лот: " + (s.lotMatch || "—") + (s.lotId ? " · ID " + s.lotId : "") + " · " + serverRule(s) + (s.pricePerHour ? " · " + s.pricePerHour + " ₽/ч" : "")),
                hint((s.auto ? "Найден автоматически · " : "") + "Ссылка: " + s.link.slice(0, 70) + (s.note ? " · " + s.note.slice(0, 60) : "")),
                Row(Btn("Изменить", "window.vrEdit('" + s.id + "')", true), Btn("Копия", "window.vrDup('" + s.id + "')", true)),
                Row(Btn(s.enabled ? "Выключить" : "Включить", "window.vrSrvToggle('" + s.id + "')", true), Btn("Удалить", "window.vrSrvDel('" + s.id + "')", true))
            ));
        });
        kids.push(Btn("Добавить сервер", "window.vrEdit('')"));
    }

    function renderEdit(kids) {
        kids.push(T(editId ? "Изменить сервер" : "Новый сервер", { bold: true }));
        kids.push(Card(
            In("Название", "f_name", gs("f_name")),
            In("VIP-ссылка (https://...)", "f_link", gs("f_link")),
            In("Привязка к лоту: текст из названия лота или ID лота", "f_match", gs("f_match")),
            In("ID лота для авто-вкл/выкл (необязательно)", "f_lotid", gs("f_lotid")),
            hint("ID лота — число из адреса funpay.com/lots/offer?id=12345")
        ));
        kids.push(Card(
            T("Срок аренды", { bold: true }),
            In("Сколько даёт 1 шт. заказа (0 — не учитывать количество)", "f_per", gs("f_per")),
            Btn("Единица: " + UNIT_NAMES[formUnit] + " (нажмите, чтобы сменить)", "window.vrUnit()", true),
            In("Фиксированный срок, минут (0 — нет)", "f_fixed", gs("f_fixed")),
            hint("Порядок: количество × единица → фиксированный срок → срок по умолчанию из настроек.")
        ));
        kids.push(Card(
            In("Цена за час, ₽ (для статистики, если FunPay не отдал сумму)", "f_price", gs("f_price")),
            In("Заметка", "f_note", gs("f_note")),
            Sw("Сервер включён", "f_on", on("f_on"), "")
        ));
        kids.push(Row(Btn("Сохранить", "window.vrSaveSrv()"), Btn("Отмена", "window.vrTab('srv')", true)));
        show(kids);
    }

    function renderTpl(kids) {
        kids.push(hint("Переменные: {buyer} {server} {link} {hours} {duration} {until} {left} {order} {rules} {lot} {prefix} {position} {bonus}"));
        if (NL_HINT) kids.push(hint(NL_HINT));
        kids.push(In("Правила ({rules}, команда «правила»)", "t_rules", C.rules, true));
        TPL_LABELS.forEach(function (x) { kids.push(In(x[1], "t_" + x[0], C.tpl[x[0]], true)); });
        kids.push(Row(Btn("Сохранить шаблоны", "window.vrSaveTpl()"), Btn("Вернуть стандартные", "window.vrResetTpl()", true)));
    }

    function renderSettings(kids) {
        kids.push(Sw("Плагин включён", "s_on", C.enabled, "window.vrToggle()"));
        kids.push(Card(
            T("Основное", { bold: true }),
            In("Срок по умолчанию, минут", "s_def", C.defaultMin),
            In("Предупреждать за N минут (через запятую)", "s_warn", C.warnings.join(", ")),
            Sw("Нет свободных — ставить в очередь (выкл — автовозврат)", "s_queue", C.noSlot === "queue", ""),
            Sw("Авто-вкл/выкл лотов по свободным серверам", "s_lots", C.autoLots, ""),
            Sw("Уведомлять меня о событиях", "s_ntf", C.notifySeller, ""),
            In("Префикс команд", "s_pre", C.prefix)
        ));
        kids.push(Card(
            T("Бонус за отзыв", { bold: true }),
            Sw("Давать бонус за отзыв", "s_bon", C.bonusOn, ""),
            In("Минимальная оценка (1–5)", "s_bstars", C.bonusStars),
            In("Бонус, минут", "s_bmin", C.bonusMin)
        ));
        kids.push(Btn("Сохранить настройки", "window.vrSaveSet()"));
        kids.push({ type: "Divider" });
        kids.push(T("Чёрный список (" + C.blacklist.length + ")", { bold: true }));
        kids.push(hint("Ник или ID покупателя. Заказы от них возвращаются автоматически."));
        C.blacklist.forEach(function (b, i) { kids.push(Row(T(b), Btn("Удалить", "window.vrBlDel(" + i + ")", true))); });
        kids.push(In("Ник или ID", "bl_add", gs("bl_add")));
        kids.push(Btn("Добавить в чёрный список", "window.vrBlAdd()", true));
        kids.push({ type: "Divider" });
        kids.push(T("Экспорт и импорт", { bold: true }));
        kids.push(hint(DESKTOP ? "«Экспорт» кладёт настройки в поле, «Импорт» читает JSON из поля." :
            "На телефоне кавычки в поле заменены на ~q (так поле не портит текст). Импорт понимает и такой вид, и обычный JSON."));
        kids.push(In("Конфигурация", "io", gs("io"), true));
        kids.push(Row(Btn("Экспорт", "window.vrExport()", true), Btn("Импорт", "window.vrImport()", true)));
    }

    function renderStats(kids) {
        var t = now(), today = HS.days[dayKey(t)] || 0, week = 0;
        for (var i = 0; i < 7; i++) week += HS.days[dayKey(t - i * 86400)] || 0;
        kids.push(Card(
            T("Всего аренд: " + HS.count + " (продлений: " + HS.ext + ")", { bold: true }),
            T("Часы: " + round1(HS.minutes / 60) + " · выручка: " + round1(HS.revenue) + " ₽"),
            T("Сегодня: " + today + " · за 7 дней: " + week),
            hint("Считается с " + when(HS.since))
        ));
        var span = Math.max(60, t - HS.since);
        kids.push(T("Загрузка серверов", { bold: true }));
        if (!C.servers.length) kids.push(hint("Серверов нет."));
        C.servers.forEach(function (s) {
            var r = rentalOf(s.id), busySec = (HS.busy[s.id] || 0) + (r ? Math.max(0, t - Math.max(r.start, HS.since)) : 0);
            kids.push(T(s.name + ": " + clamp(Math.round(busySec / span * 100), 0, 100) + "%"));
        });
        var top = Object.keys(HS.buyers).sort(function (a, b) { return HS.buyers[b] - HS.buyers[a]; }).slice(0, 5);
        kids.push(T("Топ покупателей", { bold: true }));
        if (!top.length) kids.push(hint("Пока пусто."));
        top.forEach(function (b, i) { kids.push(T((i + 1) + ". " + b + " — " + HS.buyers[b])); });
        kids.push({ type: "Divider" });
        kids.push(T("Последние аренды (" + HS.list.length + ")", { bold: true }));
        HS.list.forEach(function (h) {
            kids.push(hint(when(h.t) + " · " + (h.b || "?") + " · " + h.s + " · " + fmtMin(h.m) + " · " + round1(h.p) + " ₽" + (h.why === "refund" ? " · возврат" : "")));
        });
        kids.push(Row(Btn("Очистить историю", "window.vrClearHist()", true), Btn("Сбросить статистику", "window.vrResetStats()", true)));
    }


    function renderRoblox(kids) {
        if (!DESKTOP) kids.push(T("На Android приложение не передаёт куки сторонним сайтам, поэтому вход в Roblox и поиск приваток работают только в FunPay Tools для компьютера. Игры и лоты можно настраивать и здесь.", { color: "#D9534F" }));
        if (C.roblox.cookie) {
            kids.push(Card(
                T("Roblox: вход выполнен" + (C.roblox.name ? " — " + C.roblox.name : "") + (C.roblox.id ? " (ID " + C.roblox.id + ")" : ""), { bold: true }),
                hint("Кука хранится только в этом плагине и отправляется только на roblox.com. В экспорт она не попадает."),
                Row(Btn("Проверить вход", "window.vrRbxCheck()", true, "Проверяю..."), Btn("Выйти", "window.vrRbxLogout()", true))
            ));
        } else {
            kids.push(Card(
                T("Вход в Roblox по куке", { bold: true }),
                hint("Скопируйте значение куки .ROBLOSECURITY своего аккаунта (браузер → инструменты разработчика → Cookies → roblox.com). Никому её не передавайте."),
                In(".ROBLOSECURITY", "rb_cookie", ""),
                Btn("Войти", "window.vrRbxLogin()", false, "Вхожу...")
            ));
        }
        kids.push(Card(
            T("Поиск приваток", { bold: true }),
            Sw("Искать новые приватки автоматически", "rb_auto", C.autoScan, "window.vrRbxAuto()"),
            In("Как часто искать, минут (5–1440)", "rb_every", C.scanMin),
            Row(Btn("Сохранить", "window.vrRbxAuto()", true), Btn("Найти приватки сейчас", "window.vrRbxScan()", false, "Ищу...")),
            hint(scanState.last ? "Последний поиск " + when(scanState.last).slice(11) + ": " + scanState.text : "Поиск ещё не запускался. Найденные приватки появятся во вкладке «Серверы».")
        ));
        kids.push({ type: "Divider" });
        kids.push(T("Игры (" + C.games.length + ")", { bold: true }));
        if (!C.games.length) kids.push(hint("Добавьте игру по ID: число из ссылки roblox.com/games/123456/... Можно вставить и саму ссылку."));
        C.games.forEach(function (g) {
            var cnt = C.servers.filter(function (s) { return s.gameId === g.id; }).length;
            kids.push(Card(
                T(g.name + " · ID " + g.id, { bold: true }),
                hint("Приваток: " + cnt + " · лот: " + (g.lotId ? "ID " + g.lotId : (g.lotMatch ? "«" + g.lotMatch + "»" : "не привязан")) + " · " + g.perUnit + " " + UNIT_NAMES[g.unit] + " за 1 шт."),
                Row(Btn("Привязка", "window.vrGameEdit('" + g.id + "')", true), Btn("Создать лот", "window.vrGameLot('" + g.id + "')", true, "Создаю...")),
                Btn("Удалить игру", "window.vrGameDel('" + g.id + "')", true)
            ));
        });
        kids.push(In("ID игры или ссылка на неё", "rb_game", gs("rb_game")));
        kids.push(Btn("Добавить игру", "window.vrGameAdd()", false, "Ищу игру..."));
        kids.push({ type: "Divider" });
        kids.push(Card(
            T("Автодобавление лотов", { bold: true }),
            hint("Плагин копирует ваш лот-образец (уже выставленный лот с нужной категорией и описанием) и меняет название под игру. {game} — название игры." +
                (DESKTOP ? "" : " На Android название копии поменять нельзя: сделайте это вручную.")),
            Sw("Создавать лот, когда у игры появились приватки", "rb_autolot", C.autoLot, ""),
            In("ID лота-образца", "rb_tpl", C.lotTpl),
            In("Название лота (рус.)", "rb_title", C.lotTitle),
            In("Название лота (англ.)", "rb_title_en", C.lotTitleEn),
            In("Цена, ₽ (0 — как у образца)", "rb_price", C.lotPrice),
            Btn("Сохранить", "window.vrLotSave()")
        ));
    }

    function renderGameEdit(kids) {
        var g = gameById(editId);
        if (!g) { view = "main"; return renderInner(); }
        kids.push(T("Привязка игры: " + g.name, { bold: true }));
        kids.push(Card(
            In("ID лота FunPay (лучше всего)", "g_lotid", gs("g_lotid")),
            In("или текст из названия лота", "g_match", gs("g_match")),
            In("Сколько даёт 1 шт. заказа", "g_per", gs("g_per")),
            Btn("Единица: " + UNIT_NAMES[formUnit] + " (нажмите, чтобы сменить)", "window.vrUnit()", true),
            hint("Привязка применится ко всем найденным приваткам этой игры.")
        ));
        kids.push(Row(Btn("Сохранить", "window.vrGameSave()"), Btn("Отмена", "window.vrTab('rbx')", true)));
        show(kids);
    }

    window.vrRbxLogin = safe(function () {
        var c = cleanCookie(gs("rb_cookie"));
        if (c.length < 50) return toast("Это не похоже на куку .ROBLOSECURITY");
        var who = robloxWho(c);
        if (who.error) return toast(who.error);
        C.roblox = { cookie: c, id: who.id, name: who.name };
        saveCfg();
        fpt.ui.setState("rb_cookie", "");
        toast("Вошли как " + who.name);
        render();
    });
    window.vrRbxCheck = safe(function () {
        var who = robloxWho(C.roblox.cookie);
        if (who.error) toast(who.error);
        else { C.roblox.id = who.id; C.roblox.name = who.name; saveCfg(); toast("Вход в порядке: " + who.name); }
        render();
    });
    window.vrRbxLogout = safe(function () { C.roblox = { cookie: "", id: "", name: "" }; saveCfg(); toast("Кука удалена"); render(); });
    window.vrRbxAuto = safe(function () {
        var every = gs("rb_every").trim();
        if (!/^\d+$/.test(every) || int(every, 0) < 5 || int(every, 0) > 1440) { render(); return toast("Интервал — целое число минут от 5 до 1440"); }
        C.autoScan = on("rb_auto");
        C.scanMin = int(every, 30);
        saveCfg();
        toast(C.autoScan ? "Автопоиск: раз в " + C.scanMin + " мин" : "Автопоиск выключен");
    });
    window.vrRbxScan = safe(function () { runScan(true); render(); });
    window.vrGameAdd = safe(function () {
        var pid = parsePlaceId(gs("rb_game"));
        if (!pid) { render(); return toast("Укажите ID игры числом или ссылку roblox.com/games/..."); }
        if (gameById(pid)) { render(); return toast("Эта игра уже добавлена"); }
        var info = gameInfo(pid);
        if (info.error) { render(); return toast("Игра не добавлена: " + info.error); }
        C.games.push(normGame({ id: pid, universeId: info.universeId, name: info.name, lotMatch: info.name }));
        saveCfg();
        fpt.ui.setState("rb_game", "");
        toast("Добавлена игра: " + info.name);
        if (C.roblox.cookie) runScan(false);
        render();
    });
    window.vrGameDel = safe(function (id) {
        var g = gameById(id);
        if (!g) return render();
        var keep = 0;
        C.servers = C.servers.filter(function (s) {
            if (s.gameId !== g.id || !s.auto) return true;
            if (rentalOf(s.id)) { keep++; return true; }
            return false;
        });
        C.games.splice(C.games.indexOf(g), 1);
        saveCfg();
        syncLots();
        toast("Игра удалена" + (keep ? ". Занятых серверов оставлено: " + keep : ""));
        render();
    });
    window.vrGameEdit = safe(function (id) {
        var g = gameById(id);
        if (!g) return;
        editId = g.id;
        formUnit = g.unit;
        setStates({ g_lotid: g.lotId, g_match: g.lotMatch, g_per: g.perUnit });
        view = "game";
        render();
    });
    window.vrGameSave = safe(function () {
        var g = gameById(editId);
        if (!g) return window.vrTab("rbx");
        var lotId = gs("g_lotid").trim(), match = gs("g_match").trim(), per = gs("g_per").trim();
        if (lotId && !/^\d+$/.test(lotId)) return toast("ID лота — только цифры");
        if (!lotId && match.length < 3) return toast("Укажите ID лота или текст из названия (от 3 символов)");
        if (!/^\d+([.,]\d+)?$/.test(per) || num(per) <= 0) return toast("«За 1 шт.» — число больше 0");
        g.lotId = lotId; g.lotMatch = match; g.perUnit = num(per); g.unit = formUnit;
        applyGameBinding(g);
        saveCfg();
        lotState = {};
        syncLots();
        processQueue();
        toast("Привязка сохранена");
        tab = "rbx"; view = "main"; editId = null;
        render();
    });
    window.vrGameLot = safe(function (id) {
        var g = gameById(id);
        if (!g) return render();
        var r = createLot(g);
        toast(r.error ? "Лот не создан: " + r.error : "Создан лот " + r.id + (r.titled ? "" : ". Поменяйте его название вручную"));
        render();
    });
    window.vrLotSave = safe(function () {
        var tpl = gs("rb_tpl").trim(), price = gs("rb_price").trim();
        if (tpl && !/^\d+$/.test(tpl)) return toast("ID лота-образца — только цифры");
        if (price && !/^\d+([.,]\d+)?$/.test(price)) return toast("Цена — число");
        var title = gs("rb_title").trim(), en = gs("rb_title_en").trim();
        if (!title) return toast("Укажите название лота");
        C.lotTpl = tpl; C.lotPrice = num(price); C.lotTitle = title; C.lotTitleEn = en || title; C.autoLot = on("rb_autolot");
        if (C.autoLot && !C.lotTpl) { C.autoLot = false; saveCfg(); render(); return toast("Без лота-образца автодобавление не включить"); }
        saveCfg();
        toast("Сохранено");
        render();
    });

    // ---------------------------------------------------------------- кнопки
    window.vrTab = safe(function (t) { tab = t; view = "main"; editId = null; render(); });

    window.vrAddTime = safe(function (id, mins) {
        var r = rentalById(id);
        if (!r) { toast("Аренда уже завершилась"); return render(); }
        extendRental(r, int(mins, 30), 0, null, true);
        toast("Добавлено " + fmtMin(mins) + ", до " + when(r.end));
        render();
    });
    window.vrEnd = safe(function (id) {
        var r = rentalById(id);
        if (r) { endRental(r, "manual"); toast("Аренда завершена"); }
        render();
    });
    window.vrRemind = safe(function (id) {
        var r = rentalById(id);
        if (!r) return toast("Аренда уже завершилась");
        queueMsg(r.chatId, fill(C.tpl.warn, vars(r)));
        toast(r.chatId ? "Напоминание отправляется" : "Нет чата с покупателем");
    });
    window.vrMsg = safe(function (id) {
        var r = rentalById(id), text = gm("m_text").trim();
        if (!r) return toast("Аренда уже завершилась");
        if (!text) return toast("Сначала напишите текст в поле выше");
        if (!r.chatId) return toast("Нет чата с покупателем");
        queueMsg(r.chatId, fill(text, vars(r)));
        fpt.ui.setState("m_text", "");
        toast("Сообщение отправляется");
        render();
    });
    window.vrQDel = safe(function (i, refund) {
        var q = Q[i];
        if (!q) return render();
        Q.splice(i, 1);
        saveQ();
        if (refund) {
            var ok = true;
            (q.orders || [q.order]).forEach(function (o) { if (!refundOrder(o)) ok = false; });
            if (ok) queueMsg(q.chatId, fill(C.tpl.refunded, { buyer: q.buyer, order: q.order }));
            toast(ok ? "Деньги возвращены" : "Возврат не прошёл" + lastErr());
        } else toast("Убран из очереди");
        render();
    });

    window.vrEdit = safe(function (id) {
        var s = id ? findServer(id) : null;
        editId = s ? s.id : null;
        formUnit = s ? s.unit : "hour";
        setStates({
            f_name: s ? s.name : "", f_link: s ? s.link : "", f_match: s ? s.lotMatch : "", f_lotid: s ? s.lotId : "",
            f_per: s ? s.perUnit : 1, f_fixed: s ? s.fixedMin : 0, f_price: s ? s.pricePerHour : 0, f_note: s ? s.note : "",
            f_on: s ? (s.enabled ? "true" : "false") : "true",
        });
        view = "edit";
        render();
    });
    window.vrUnit = safe(function () { formUnit = UNIT_ORDER[(UNIT_ORDER.indexOf(formUnit) + 1) % UNIT_ORDER.length]; render(); });
    window.vrSaveSrv = safe(function () {
        var name = gs("f_name").trim(), link = gs("f_link").trim(), match = gs("f_match").trim(), lotId = gs("f_lotid").trim();
        var perRaw = gs("f_per").trim(), fixRaw = gs("f_fixed").trim(), priceRaw = gs("f_price").trim();
        if (!name) return toast("Укажите название сервера");
        if (!/^https?:\/\/\S+$/i.test(link)) return toast("Ссылка должна начинаться с http:// или https://");
        if (lotId && !/^\d+$/.test(lotId)) return toast("ID лота — только цифры");
        if (!match && !lotId) return toast("Укажите привязку к лоту: текст из названия или ID");
        if (match && match.length < 3 && !/^\d+$/.test(match)) return toast("Привязка слишком короткая: минимум 3 символа");
        if (perRaw && !(num(perRaw) >= 0) || /[^\d.,\s]/.test(perRaw)) return toast("«За 1 шт.» — число, 0 или больше");
        if (fixRaw && !/^\d+$/.test(fixRaw)) return toast("Фиксированный срок — целое число минут");
        if (priceRaw && /[^\d.,\s]/.test(priceRaw)) return toast("Цена за час — число");
        var data = normServer({
            id: editId || newId(), name: name, link: link, lotMatch: match, lotId: lotId, unit: formUnit,
            perUnit: num(perRaw), fixedMin: int(fixRaw, 0), pricePerHour: num(priceRaw), note: gs("f_note").trim(), enabled: on("f_on"),
        });
        var old = editId ? findServer(editId) : null;
        if (old) C.servers[C.servers.indexOf(old)] = data; else C.servers.push(data);
        saveCfg();
        var r = rentalOf(data.id);
        if (r) { r.server = data.name; r.link = data.link; saveR(); }
        toast(old ? "Сервер сохранён" : "Сервер добавлен");
        tab = "srv"; view = "main"; editId = null;
        processQueue();
        syncLots();
        render();
    });
    window.vrDup = safe(function (id) {
        var s = findServer(id);
        if (!s) return;
        var c = normServer(JSON.parse(JSON.stringify(s)));
        c.id = newId();
        c.name = (s.name + " (копия)").slice(0, 60);
        C.servers.splice(C.servers.indexOf(s) + 1, 0, c);
        saveCfg();
        toast("Копия создана — не забудьте поменять ссылку");
        processQueue();
        syncLots();
        render();
    });
    window.vrSrvToggle = safe(function (id) {
        var s = findServer(id);
        if (!s) return;
        s.enabled = !s.enabled;
        saveCfg();
        toast(s.enabled ? "Сервер включён" : "Сервер выключен (текущая аренда доработает до конца)");
        if (s.enabled) processQueue();
        syncLots();
        render();
    });
    window.vrSrvDel = safe(function (id) {
        var s = findServer(id);
        if (!s) return;
        if (rentalOf(id)) return toast("Сервер сейчас занят: сначала завершите аренду");
        C.servers.splice(C.servers.indexOf(s), 1);
        saveCfg();
        toast("Сервер удалён");
        syncLots();
        render();
    });

    window.vrSaveTpl = safe(function () {
        var tpl = {}, empty = [];
        TPL_LABELS.forEach(function (x) {
            var v = gm("t_" + x[0]).trim();
            if (!v) empty.push(x[1]);
            tpl[x[0]] = v;
        });
        if (empty.length) return toast("Пустой шаблон: " + empty[0]);
        if (tpl.welcome.indexOf("{link}") < 0 || tpl.granted.indexOf("{link}") < 0) return toast("В приветствии и выдаче из очереди должна быть {link}");
        C.tpl = tpl;
        C.rules = gm("t_rules").trim();
        saveCfg();
        toast("Шаблоны сохранены");
        render();
    });
    window.vrResetTpl = safe(function () {
        C.tpl = JSON.parse(JSON.stringify(DEF_TPL));
        C.rules = DEF_RULES;
        saveCfg();
        toast("Вернул стандартные шаблоны");
        render();
    });

    window.vrToggle = safe(function () {
        C.enabled = on("s_on");
        saveCfg();
        toast(C.enabled ? "VIP Rent включён" : "VIP Rent выключен: новые заказы не обрабатываются, начатые аренды доработают");
        if (C.enabled) { processQueue(); syncLots(); }
    });
    window.vrSaveSet = safe(function () {
        var def = gs("s_def").trim(), warnRaw = gs("s_warn").trim(), pre = gs("s_pre").trim();
        var bs = gs("s_bstars").trim(), bm = gs("s_bmin").trim();
        if (!/^\d+$/.test(def) || int(def, 0) < 1 || int(def, 0) > 525600) return toast("Срок по умолчанию — целое число минут от 1 до 525600");
        var bad = warnRaw.split(/[,;\s]+/).filter(function (x) { return x && !/^\d+$/.test(x); });
        if (bad.length) return toast("Предупреждения: только числа через запятую (ошибка в «" + bad[0] + "»)");
        var warns = parseWarnings(warnRaw);
        if (!pre || /\s/.test(pre) || pre.length > 3) return toast("Префикс команд — от 1 до 3 символов без пробелов");
        if (!/^[1-5]$/.test(bs)) return toast("Минимальная оценка — число от 1 до 5");
        if (!/^\d+$/.test(bm) || int(bm, 0) < 1 || int(bm, 0) > 10080) return toast("Бонус — целое число минут от 1 до 10080");
        C.defaultMin = int(def, 60);
        C.warnings = warns;
        C.prefix = pre;
        C.noSlot = on("s_queue") ? "queue" : "refund";
        var lotsWas = C.autoLots;
        C.autoLots = on("s_lots");
        C.notifySeller = on("s_ntf");
        C.bonusOn = on("s_bon");
        C.bonusStars = int(bs, 5);
        C.bonusMin = int(bm, 30);
        saveCfg();
        if (C.autoLots && !lotsWas) { lotState = {}; syncLots(); }
        toast("Настройки сохранены");
        render();
    });
    window.vrBlAdd = safe(function () {
        var v = gs("bl_add").trim();
        if (!v) return toast("Введите ник или ID");
        if (C.blacklist.some(function (x) { return norm(x) === norm(v); })) return toast("Уже в списке");
        C.blacklist.push(v);
        saveCfg();
        fpt.ui.setState("bl_add", "");
        toast("Добавлен в чёрный список");
        render();
    });
    window.vrBlDel = safe(function (i) {
        if (i >= 0 && i < C.blacklist.length) { C.blacklist.splice(i, 1); saveCfg(); toast("Удалён из чёрного списка"); }
        render();
    });
    window.vrExport = safe(function () {
        var copy = JSON.parse(JSON.stringify(C));
        copy.roblox.cookie = "";   // куку в экспорт не кладём
        fpt.ui.setState("io", packJson(JSON.stringify(copy)));
        toast("Конфигурация в поле — скопируйте её");
        render();
    });
    window.vrImport = safe(function () {
        var data = unpackJson(gs("io"));
        if (!data || typeof data !== "object" || Array.isArray(data)) return toast("Не получилось прочитать JSON");
        if (!Array.isArray(data.servers) && !data.tpl) return toast("Это не похоже на конфигурацию VIP Rent");
        var next = normCfg(data);
        if (!next.roblox.cookie) next.roblox = C.roblox;   // вход в Roblox при импорте сохраняется
        // сервер с активной арендой нельзя потерять при импорте
        R.forEach(function (r) {
            if (!next.servers.some(function (s) { return s.id === r.serverId; })) {
                var s = findServer(r.serverId);
                if (s) next.servers.push(s);
            }
        });
        C = next;
        saveCfg();
        lotState = {};
        processQueue();
        syncLots();
        toast("Импортировано серверов: " + C.servers.length);
        render();
    });
    window.vrClearHist = safe(function () { HS.list = []; saveH(); toast("История очищена"); render(); });
    window.vrResetStats = safe(function () {
        HS = normHist({ list: HS.list });
        saveH();
        toast("Статистика сброшена");
        render();
    });

    // ---------------------------------------------------------------- запуск
    // Аренды восстановлены из хранилища; просроченные за время простоя закроются на первом же тике.
    setInterval(tick, 1000);
    render();
    try { tick(); } catch (e) {}
    log("запущен: серверов " + C.servers.length + ", активных аренд " + R.length + ", в очереди " + Q.length);
    }
    try { main(); } catch (e) { bootError("main", e); }
})();
