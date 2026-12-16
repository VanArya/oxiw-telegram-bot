const express = require("express");
const app = express();
const PORT = process.env.PORT || 3000;

// Bind the HTTP port before loading Google SDKs and the bot's other modules.
// Render's web-service port scan can then succeed even when cold module loading is slow.
app.get("/health/live", (req, res) => {
  res.status(200).json({ status: "live" });
});
app.listen(PORT, () => {
  console.info(`OXIW Telegram Bot HTTP listener bound on port ${PORT}`);
});

// Load heavier dependencies only after the web service has opened its port.
const fs = require("fs");
const { google } = require("googleapis");
const { Firestore } = require("@google-cloud/firestore");
const { createFirestorePaymentApprovalStore } = require("./src/payment-approval-store");
const { summarizePaymentSheets } = require("./src/payment-report");
const { getPaymentDetails, formatCardNumber } = require("./src/payment-config");
const { createTelegramCatalogClient } = require("./src/telegram-catalog-client");
const { generateDownloadToken } = require("./src/download-token");
const { isPrivateTelegramChat } = require("./src/telegram-chat-scope");
const { createExpiringMap } = require("./src/expiring-map");

const catalogClient = createTelegramCatalogClient({
  baseUrl: process.env.CATALOG_API_BASE_URL || "https://oxiw-catalog-core.onrender.com"
});
const {
  registerTelegramWebhook,
  logSafeError,
  logTelegramApiResult
} = require("./security");

const TELEGRAM_WEBHOOK_SECRET =
  process.env.TELEGRAM_WEBHOOK_SECRET;

const TELEGRAM_BOT_TOKEN =
  process.env.TELEGRAM_BOT_TOKEN;

const { createTelegramPublicIdentityHandler } = require("./src/telegram-public-identity");

// The public endpoint returns only the bot's public username, never its token.
app.get(
  "/public/bot-info",
  createTelegramPublicIdentityHandler({ botToken: TELEGRAM_BOT_TOKEN })
);

const SPREADSHEET_ID =
  "17hDL6GiIKpEn3t6-qS99e2FTXnErrI9F-eDG5uOwthc";

const GOOGLE_KEY_FILE =
  process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  "/etc/secrets/google-service-account.json";

const paymentApprovalStore = createFirestorePaymentApprovalStore({
  firestore: new Firestore({
    keyFilename: GOOGLE_KEY_FILE,
    ...(process.env.PAYMENT_FIRESTORE_PROJECT_ID
      ? { projectId: process.env.PAYMENT_FIRESTORE_PROJECT_ID }
      : {})
  }),
  spreadsheetId: SPREADSHEET_ID
});

app.get("/health/ready", async (req, res) => {
  const ready =
    Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_WEBHOOK_SECRET) &&
    fs.existsSync(GOOGLE_KEY_FILE);

  if (!ready) {
    return res.status(503).json({ status: "not_ready" });
  }

  let sheets;
  try {
    sheets = await getGoogleSheets();
  } catch (error) {
    logSafeError(console, "Bot readiness check failed", error, { stage: "google_sheets_client" });
    return res.status(503).json({ status: "not_ready" });
  }

  try {
    await paymentApprovalStore.checkAccess();
  } catch (error) {
    logSafeError(console, "Bot readiness check failed", error, { stage: "firestore_access" });
    return res.status(503).json({ status: "not_ready" });
  }

  try {
    await catalogClient.checkAccess();
  } catch (error) {
    logSafeError(console, "Bot readiness check failed", error, { stage: "catalog_api" });
    return res.status(503).json({ status: "not_ready" });
  }

  try {
    await sheets.spreadsheets.get({
      spreadsheetId: SPREADSHEET_ID,
      fields: "spreadsheetId"
    });
    return res.status(200).json({ status: "ready" });
  } catch (error) {
    logSafeError(console, "Bot readiness check failed", error, { stage: "spreadsheet_read" });
    return res.status(503).json({ status: "not_ready" });
  }
});

const ADMIN_TELEGRAM_ID = "170870143";

const DOWNLOAD_BOT_USERNAME = "OXIW_DOWNLOAD_bot";

function isAdmin(chatId) {
  return String(chatId) === ADMIN_TELEGRAM_ID;
}

/* =========================
   وضعیت کاربران
========================= */

// Per-user conversational state is ephemeral; expire idle sessions and cap memory use.
const userStates = createExpiringMap({ ttlMs: 30 * 60 * 1000, maxEntries: 2000 });
const paymentApprovalLocks = new Set();
const paymentRejectionLocks = new Set();

async function createDownloadToken(
  chatId,
  movie
) {

  const token = generateDownloadToken();

  const movieCode =
    String(
      movie["کد سیستم"] || ""
    ).trim();

  await saveDownloadToken(
    token,
    chatId,
    movieCode
  );

  return token;

}

/* =========================
   Google Sheets
========================= */

async function getGoogleSheets() {

  if (!fs.existsSync(GOOGLE_KEY_FILE)) {
    throw new Error(
      "Google service-account credentials file is unavailable. Set GOOGLE_APPLICATION_CREDENTIALS to an existing JSON file."
    );
  }

  const auth =
    new google.auth.GoogleAuth({
      keyFile: GOOGLE_KEY_FILE,
      scopes: [
  "https://www.googleapis.com/auth/spreadsheets"
]
    });

  const client =
    await auth.getClient();

  return google.sheets({
    version: "v4",
    auth: client
  });
}


async function getMovies(options = {}) {
  return catalogClient.listMovies(options);
}

async function getSeries(options = {}) {
  return catalogClient.listSeries(options);
}

/* =========================
   ثبت Token دانلود
========================= */

async function saveDownloadToken(
  token,
  chatId,
  movieCode
) {

  const sheets =
    await getGoogleSheets();

  const now =
    new Date();

  const expiresAt =
    new Date(
      now.getTime() + 5 * 60 * 1000
    );

  await sheets.spreadsheets.values.append({

    spreadsheetId:
      SPREADSHEET_ID,

    range:
      "توکن دانلود!A:G",

    valueInputOption:
      "USER_ENTERED",

    requestBody: {

      values: [[

        now,

        token,

        String(chatId),

        String(movieCode),

        "فعال",

        expiresAt,

        ""

      ]]

    }

  });

  return {
    createdAt: now,
    expiresAt: expiresAt
  };

}

/* =========================
   کیف پول توکن
========================= */

async function getOrCreateWallet(
  chatId,
  telegramUser
) {

  const sheets =
    await getGoogleSheets();

  const telegramId =
    String(
      telegramUser?.id || chatId
    );

  const name =
    [
      telegramUser?.first_name,
      telegramUser?.last_name
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

  const response =
    await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: "کیف پول"
    });

  const values =
    response.data.values || [];

  /*
    اگر کیف پول وجود داشته باشد
    موجودی آن را برمی‌گردانیم.
  */

  for (let i = 1; i < values.length; i++) {

    const row =
      values[i];

    const rowTelegramId =
      String(row[0] || "").trim();

    if (rowTelegramId === telegramId) {

      return {
        telegramId: telegramId,
        name: row[1] || name,
        balance: Number(row[2] || 0),
        exists: true
      };
    }
  }

  /*
    اگر کیف پول وجود نداشته باشد،
    یک کیف پول جدید با موجودی صفر می‌سازیم.
  */

  await sheets.spreadsheets.values.append({
    spreadsheetId: SPREADSHEET_ID,
    range: "کیف پول",
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [[
        telegramId,
        name,
        0,
        new Date()
      ]]
    }
  });

  console.info("New wallet created");

  return {
    telegramId: telegramId,
    name: name,
    balance: 0,
    exists: false
  };
}


async function getWalletBalance(
  chatId,
  telegramUser
) {

  const wallet =
    await getOrCreateWallet(
      chatId,
      telegramUser
    );

  return wallet.balance;
}

async function registerTelegramVisit(message) {
  const sheets = await getGoogleSheets();

  const user = message.from || {};

  const telegramId = user.id
    ? String(user.id)
    : "";

  const username = user.username
    ? "@" + user.username
    : "";

  const name =
    [user.first_name, user.last_name]
      .filter(Boolean)
      .join(" ")
      .trim();

  await sheets.spreadsheets.values.append({
    spreadsheetId: SPREADSHEET_ID,
    range: "بازدیدها",
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [[
        new Date(),
        "تلگرام",
        telegramId,
        username,
        name
      ]]
    }
  });

  console.info("Telegram visit registered");
}

async function registerTelegramMovieView(message, movie) {
  const sheets = await getGoogleSheets();

  const user = message.from || {};

  const visitorId = user.id
    ? String(user.id)
    : "UNKNOWN";

  const username = user.username
    ? "@" + user.username
    : "";

  const name =
    [user.first_name, user.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() || "مهمان";

  const movieName =
    movie["اسم فیلم"] ||
    movie["اسم  فیلم"] ||
    "بدون نام";

  await sheets.spreadsheets.values.append({
    spreadsheetId: SPREADSHEET_ID,
    range: "بازدید فیلم ها",
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [[
        new Date(),
        movieName,
        visitorId,
        username,
        name
      ]]
    }
  });

  console.info("Telegram movie view registered");
}

async function registerTelegramSeriesView(message, series) {
  const sheets = await getGoogleSheets();

  const user = message.from || {};

  const visitorId = user.id
    ? String(user.id)
    : "UNKNOWN";

  const username = user.username
    ? "@" + user.username
    : "";

  const name =
    [user.first_name, user.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() || "مهمان";

  const seriesName =
    series["اسم فیلم"] ||
    series["اسم  فیلم"] ||
    "بدون نام";

  await sheets.spreadsheets.values.append({
    spreadsheetId: SPREADSHEET_ID,
    range: "بازدید فیلم ها",
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [[
        new Date(),
        seriesName,
        visitorId,
        username,
        name
      ]]
    }
  });

  console.info("Telegram series view registered");
}

/* =========================
   ثبت رسید پرداخت
========================= */

async function registerPaymentReceipt(
  message,
  fileId
) {

  const sheets =
    await getGoogleSheets();

  const telegramUser =
    message.from || {};

  const telegramId =
    telegramUser.id
      ? String(telegramUser.id)
      : String(message.chat.id);

  const response =
    await sheets.spreadsheets.values.get({
      spreadsheetId:
        SPREADSHEET_ID,
      range:
        "درخواست پرداخت"
    });

  const values =
    response.data.values || [];

  /*
    پیدا کردن آخرین درخواست پرداخت
    همین کاربر که هنوز منتظر رسید است.
  */

  let targetRow = -1;

  for (
    let i = values.length - 1;
    i >= 1;
    i--
  ) {

    const row =
      values[i];

    const rowTelegramId =
      String(row[1] || "").trim();

    const status =
      String(row[6] || "").trim();

    if (
      rowTelegramId === telegramId &&
      status === "در انتظار رسید"
    ) {

      targetRow =
        i + 1;

      break;
    }
  }

  if (targetRow === -1) {

    return {
      success: false,
      reason: "NO_PENDING_REQUEST"
    };
  }

  /*
    ستون‌ها:
    1 زمان درخواست
    2 شماره تلگرام
    3 نام کاربر
    4 بسته
    5 مبلغ
    6 توکن
    7 وضعیت
    8 کد پیگیری
    9 رسید file_id
    10 زمان بررسی
    11 توضیح مدیر
  */

  await sheets.spreadsheets.values.update({

    spreadsheetId:
      SPREADSHEET_ID,

    range:
      `درخواست پرداخت!G${targetRow}:I${targetRow}`,

    valueInputOption:
      "USER_ENTERED",

    requestBody: {
      values: [[
        "در انتظار بررسی",
        "",
        fileId
      ]]
    }

  });

  console.info("Payment receipt registered");

  return {
    success: true,
    row: targetRow
  };
}

/* =========================
   Telegram
========================= */

async function sendTelegramMessage(
  chatId,
  text,
  keyboard = null
) {

  const url =
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  const payload = {
    chat_id: chatId,
    text: text
  };

  if (keyboard) {

    payload.reply_markup = {
      inline_keyboard: keyboard
    };

  }

  const response =
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

  const result =
    await response.json();

  logTelegramApiResult(console, "Telegram message response", result);

  return result;
}


async function sendTelegramPhoto(
  chatId,
  photoUrl,
  caption,
  keyboard = null
) {

  const url =
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`;

  const payload = {
    chat_id: chatId,
    photo: photoUrl,
    caption: caption
  };

  if (keyboard) {

    payload.reply_markup = {
      inline_keyboard: keyboard
    };

  }

  const response =
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

  const result =
    await response.json();

  logTelegramApiResult(console, "Telegram photo response", result);

  if (!result.ok) {

    throw new Error(
      result.description ||
      "Telegram sendPhoto failed"
    );

  }

  return result;
}


/* =========================
   منوی اصلی
========================= */

function getMainKeyboard(chatId) {

  const keyboard = [

    [
      {
        text: "🎬 جستجوی فیلم",
        callback_data: "search_movie"
      },
      {
        text: "📺 جستجوی سریال",
        callback_data: "search_series"
      }
    ],

    [
      {
        text: "⭐ پیشنهاد کلوپ سفید",
        callback_data: "club_recommend"
      }
    ],

    [
      {
        text: "💰 کیف پول",
        callback_data: "wallet"
      }
    ],

    [
      {
        text: "🎲 پیشنهاد تصادفی",
        callback_data: "random_movie"
      },
      {
        text: "ℹ️ راهنما",
        callback_data: "help"
      }
    ]

  ];

  if (isAdmin(chatId)) {

    keyboard.push([
      {
        text: "👨‍💼 مدیریت",
        callback_data: "admin_panel"
      }
    ]);

  }

  return keyboard;
}

function getHomeButton() {

  return [
    {
      text: "🏠 منوی اصلی",
      callback_data: "main_menu"
    }
  ];
}


/* =========================
   نمایش جزئیات فیلم
========================= */

async function showMovie(chatId, movie, isRecommendation = false, nextRecommendationCallback = "recommend_next_cinema") {

  try {
    const state = userStates.get(chatId);

    await registerTelegramMovieView(
      {
        from: state?.telegramUser || {}
      },
      movie
    );
  } catch (error) {
    logSafeError(console, "Telegram movie view log error", error);
  }
  
  let message =
    `🎬 ${movie["اسم فیلم"] || "بدون نام"}\n\n`;
  if (movie["سازنده"]) message += `🌍 کشور سازنده: ${movie["سازنده"]}\n`;

  if (movie["سال"]) {

    message +=
      `📅 سال: ${movie["سال"]}\n`;

  }

  if (movie["ژانر"]) {

    message +=
      `🎭 ژانر: ${movie["ژانر"]}\n`;

  }

  if (movie["امتیاز"]) {

    message +=
      `⭐ امتیاز: ${movie["امتیاز"]}\n`;

  }

  if (movie["زبان"]) {

    message +=
      `🌐 زبان: ${movie["زبان"]}\n`;

  }

  if (movie["بازیگران"]) {

    message +=
      `\n👥 بازیگران:\n${movie["بازیگران"]}\n`;

  }

  if (movie["خلاصه داستان"]) {

    message +=
      `\n📝 خلاصه داستان:\n${movie["خلاصه داستان"]}\n`;

  }


  const keyboard = [];


  if (movie["لینک تریلر"]) {

    keyboard.push([
      {
        text: "▶️ تریلر",
        url: movie["لینک تریلر"]
      }
    ]);

  }

keyboard.push([
  {
    text: "⬇️ دانلود فیلم",
    callback_data: "download_movie"
  }
]);
  
  if (isRecommendation) {
  keyboard.push([
    {
      text: "🔄 پیشنهاد بعدی",
      callback_data: nextRecommendationCallback
    }
  ]);
}

  keyboard.push([
    {
      text: "🔙 بازگشت به نتایج",
      callback_data: "back_results"
    }
  ]);


  keyboard.push([
    {
      text: "🏠 منوی اصلی",
      callback_data: "main_menu"
    }
  ]);


  const posterUrl =
    String(
      movie["پوستر فیلم"] || ""
    ).trim();


  if (posterUrl) {

    try {

      const photoResult =
        await sendTelegramPhoto(
          chatId,
          posterUrl,
          message,
          keyboard
        );

      if (
        photoResult &&
        photoResult.ok
      ) {

        return;

      }

    } catch (error) {

      logSafeError(console, "Poster error", error);

    }

  }


  await sendTelegramMessage(
    chatId,
    message,
    keyboard
  );
}

async function showSeries(chatId, series, isRecommendation = false, nextRecommendationCallback = "recommend_next_series") {

  try {
    const state =
      userStates.get(chatId);

    await registerTelegramSeriesView(
      {
        from:
          state?.telegramUser || {}
      },
      series
    );

  } catch (error) {

    logSafeError(console, "Telegram series view log error", error);

  }
  
    let message =
    `📺 ${series["اسم فیلم"] || "بدون نام"}\n\n`;
  if (series["سازنده"]) message += `🌍 کشور سازنده: ${series["سازنده"]}\n`;

  if (
    series["سال شروع"] ||
    series["سال پایان"]
  ) {

    message +=
      `📅 سال پخش: ` +
      `${series["سال شروع"] || "نامشخص"}` +
      ` تا ` +
      `${series["سال پایان"] || "نامشخص"}\n`;
  }

  if (series["تعداد فصل و قسمت"]) {

    message +=
      `📺 تعداد فصل و قسمت: ` +
      `${series["تعداد فصل و قسمت"]}\n`;
  }

  if (series["ژانر"]) {

    message +=
      `🎭 ژانر: ${series["ژانر"]}\n`;
  }

  if (series["امتیاز"]) {

    message +=
      `⭐ امتیاز: ${series["امتیاز"]}\n`;
  }

  if (series["زبان"]) {

    message +=
      `🌐 زبان: ${series["زبان"]}\n`;
  }

  if (series["بازیگران"]) {

    message +=
      `\n👥 بازیگران:\n${series["بازیگران"]}\n`;
  }

  if (series["خلاصه داستان"]) {

    message +=
      `\n📝 خلاصه داستان:\n${series["خلاصه داستان"]}\n`;
  }

  const keyboard = [];


  if (series["لینک تریلر"]) {

    keyboard.push([
      {
        text: "▶️ تریلر",
        url: series["لینک تریلر"]
      }
    ]);

  }

if (isRecommendation) {
  keyboard.push([
    {
      text: "🔄 پیشنهاد بعدی",
      callback_data: nextRecommendationCallback
    }
  ]);
}

  
  keyboard.push([
    {
      text: "🔙 بازگشت به نتایج",
      callback_data: "back_series_results"
    }
  ]);


  keyboard.push([
    {
      text: "🏠 منوی اصلی",
      callback_data: "main_menu"
    }
  ]);


  const posterUrl =
    String(
      series["پوستر فیلم"] || ""
    ).trim();


  if (posterUrl) {

    try {

      const photoResult =
        await sendTelegramPhoto(
          chatId,
          posterUrl,
          message,
          keyboard
        );

      if (
        photoResult &&
        photoResult.ok
      ) {
        return;
      }

    } catch (error) {

      logSafeError(console, "Series poster error", error);

    }

  }


  await sendTelegramMessage(
    chatId,
    message,
    keyboard
  );
}

/* =========================
   جستجوی فیلم
========================= */

async function searchMovies(chatId, searchText, origin) {
  let results;
  try {
    results = await catalogClient.searchMovies(searchText, origin);
  } catch (error) {
    logSafeError(console, "Catalog movie search error", error);
    await sendTelegramMessage(chatId, "❌ دریافت کاتالوگ فیلم در حال حاضر ممکن نیست. لطفاً کمی بعد دوباره تلاش کنید.", [getHomeButton()]);
    return;
  }

  results = results.slice(0, 10);
  if (!results.length) {
    await sendTelegramMessage(chatId, "❌ فیلمی با این نام در محدوده انتخاب‌شده پیدا نشد.\n\nنام دیگری وارد کنید.", [getHomeButton()]);
    return;
  }

  const keyboard = results.map((movie, index) => {
    const title = movie["اسم فیلم"] || "بدون نام";
    const country = movie["سازنده"] ? ` · ${movie["سازنده"]}` : "";
    const year = movie["سال"] ? ` — ${movie["سال"]}` : "";
    return [{
      text: `${index + 1}. ${title}${country}${year}`,
      callback_data: `movie_${index}`
    }];
  });
  keyboard.push(getHomeButton());

  userStates.set(chatId, { mode: "movie_results", results });
  await sendTelegramMessage(chatId, "🎬 نتایج جستجو:\n\nفیلم موردنظر را انتخاب کنید:", keyboard);
}

async function searchSeries(chatId, searchText, origin) {
  let results;
  try {
    results = await catalogClient.searchSeries(searchText, origin);
  } catch (error) {
    logSafeError(console, "Catalog series search error", error);
    await sendTelegramMessage(chatId, "❌ دریافت کاتالوگ سریال در حال حاضر ممکن نیست. لطفاً کمی بعد دوباره تلاش کنید.", [getHomeButton()]);
    return;
  }

  results = results.slice(0, 10);
  if (!results.length) {
    await sendTelegramMessage(chatId, "❌ سریالی با این نام در محدوده انتخاب‌شده پیدا نشد.\n\nنام دیگری وارد کنید.", [getHomeButton()]);
    return;
  }

  const keyboard = results.map((item, index) => {
    const title = item["اسم فیلم"] || "بدون نام";
    const country = item["سازنده"] ? ` · ${item["سازنده"]}` : "";
    const year = item["سال شروع"] ? ` — ${item["سال شروع"]}` : "";
    return [{
      text: `${index + 1}. ${title}${country}${year}`,
      callback_data: `series_${index}`
    }];
  });
  keyboard.push(getHomeButton());

  userStates.set(chatId, { mode: "series_results", results });
  await sendTelegramMessage(chatId, "📺 نتایج جستجوی سریال:\n\nسریال موردنظر را انتخاب کنید:", keyboard);
}

/* =========================
   پیشنهاد کلوپ سفید
========================= */

async function recommendCinema(
  chatId
) {

  const movies =
    await getMovies({ origin: 'foreign' });

  const recommended =
    movies.filter(movie =>
      String(
        movie["پیشنهادی"] || ""
      ).trim() === "پیشنهادی"
    );

  if (!recommended.length) {

    await sendTelegramMessage(
      chatId,
      "❌ در حال حاضر فیلم پیشنهادی‌ای وجود ندارد.",
      [
        getHomeButton()
      ]
    );

    return;
  }

  const state =
    userStates.get(chatId) || {};

  const shownRecommendations =
    state.shownRecommendations || [];

  const available =
    recommended.filter(movie => {

      const code =
        String(
          movie["کد سیستم"] || ""
        ).trim();

      return !shownRecommendations.includes(code);
    });

  const candidates =
    available.length
      ? available
      : recommended;

  const randomIndex =
    Math.floor(
      Math.random() * candidates.length
    );

  const movie =
    candidates[randomIndex];

  const movieCode =
    String(
      movie["کد سیستم"] || ""
    ).trim();

  userStates.set(
    chatId,
    {
      ...state,
      shownRecommendations: [
        ...shownRecommendations,
        movieCode
      ]
    }
  );

  await showMovie(
  chatId,
  movie,
  true
);
}

async function recommendSeries(
  chatId
) {

  const allSeries =
  await getSeries({ origin: 'foreign' });

const recommended =
  allSeries.filter(item =>
      String(
        item["پیشنهادی"] || ""
      ).trim() === "پیشنهادی"
    );

  if (!recommended.length) {

    await sendTelegramMessage(
      chatId,
      "❌ در حال حاضر سریال پیشنهادی‌ای وجود ندارد.",
      [
        getHomeButton()
      ]
    );

    return;
  }

  const state =
    userStates.get(chatId) || {};

  const shownRecommendations =
    state.shownSeriesRecommendations || [];

  const available =
    recommended.filter(item => {

      const code =
        String(
          item["کد سیستم"] || ""
        ).trim();

      return !shownRecommendations.includes(code);
    });

  const candidates =
    available.length
      ? available
      : recommended;

  const randomIndex =
    Math.floor(
      Math.random() * candidates.length
    );

  const series =
    candidates[randomIndex];

  const seriesCode =
    String(
      series["کد سیستم"] || ""
    ).trim();

  userStates.set(
    chatId,
    {
      ...state,
      shownSeriesRecommendations: [
        ...shownRecommendations,
        seriesCode
      ]
    }
  );

  await showSeries(
    chatId,
    series,
    true
  );
}

/* =========================
   پردازش پیام
========================= */

async function processMessage(
  message
) {

  const chatId =
    message.chat.id;

  if (!isPrivateTelegramChat(message.chat)) {
    await sendTelegramMessage(
      chatId,
      "برای حفظ امنیت حساب و جلوگیری از تداخل وضعیت کاربران، لطفاً ربات را در گفت‌وگوی خصوصی باز کنید."
    );
    return;
  }

  const text =
    String(
      message.text || ""
    ).trim();


  if (text === "/start") {

    userStates.delete(chatId);

    try {
  await registerTelegramVisit(message);
} catch (error) {
  logSafeError(console, "Telegram visit log error", error);
}
    
    await sendTelegramMessage(

      chatId,

      "🎬 کلوپ سفید | OXIW\n\n" +
      "به کلوپ سفید خوش آمدید.\n\n" +
      "چه کاری می‌خواهید انجام دهید؟",

      getMainKeyboard(chatId)

    );

    return;
  }

  /* =========================
   دریافت رسید پرداخت
========================= */

if (
  message.photo &&
  message.photo.length
) {

  const photo =
    message.photo[
      message.photo.length - 1
    ];

  const fileId =
    photo.file_id;

  try {

    const result =
      await registerPaymentReceipt(
        message,
        fileId
      );

    if (!result.success) {

      await sendTelegramMessage(
        chatId,

        "⚠️ درخواست پرداختی که منتظر رسید باشد پیدا نشد.",

        [
          getHomeButton()
        ]
      );

      return;
    }

    await sendTelegramMessage(
      chatId,

      "✅ رسید شما دریافت شد.\n\n" +
      "درخواست پرداخت شما در انتظار بررسی مدیر قرار گرفت.\n\n" +
      "پس از تأیید پرداخت، توکن‌ها به کیف پول شما اضافه خواهند شد.",

      [
        [
          {
            text: "💰 کیف پول",
            callback_data: "wallet"
          }
        ],
        getHomeButton()
      ]
    );

  } catch (error) {

    logSafeError(console, "Payment receipt error", error);

    await sendTelegramMessage(
      chatId,

      "❌ در ثبت رسید مشکلی پیش آمد.\n\n" +
      "لطفاً دوباره تلاش کنید.",

      [
        getHomeButton()
      ]
    );
  }

  return;
}

  const state =
    userStates.get(chatId);

if (message.from) {
  const currentState =
    userStates.get(chatId) || {};

  currentState.telegramUser =
    message.from;

  userStates.set(
    chatId,
    currentState
  );
}

  
  if (
    state &&
    state.mode === "search_movie"
  ) {

    await searchMovies(chatId, text, state.origin);

    return;
  }

  if (
  state &&
  state.mode === "search_series"
) {

  await searchSeries(chatId, text, state.origin);

  return;
}

  await sendTelegramMessage(

    chatId,

    "برای شروع، از منوی زیر یک گزینه را انتخاب کنید:",

    getMainKeyboard(chatId)

  );
}

/* =========================
   نمایش درخواست‌های پرداخت
========================= */

async function showAdminFinanceReport(chatId) {
  if (!isAdmin(chatId)) {
    await sendTelegramMessage(chatId, "⛔️ شما دسترسی مدیریت ندارید.", [getHomeButton()]);
    return;
  }

  try {
    const sheets = await getGoogleSheets();
    const [paymentResponse, transactionResponse] = await Promise.all([
      sheets.spreadsheets.values.get({
        spreadsheetId: SPREADSHEET_ID,
        range: "درخواست پرداخت"
      }),
      sheets.spreadsheets.values.get({
        spreadsheetId: SPREADSHEET_ID,
        range: "تراکنش توکن"
      })
    ]);
    const report = summarizePaymentSheets(
      paymentResponse.data.values || [],
      transactionResponse.data.values || []
    );
    const reconciliation = report.reconciliationClean
      ? "✅ دفتر تراکنش با درخواست‌های تأییدشده تطبیق دارد."
      : "⚠️ مغایرت در دفتر تراکنش وجود دارد؛ قبل از بستن حساب بررسی شود.";

    const text =
      "📊 گزارش مالی OXIW\n\n" +
      `📋 کل درخواست‌ها: ${report.totalRequests}\n` +
      `⏳ در انتظار رسید: ${report.pendingReceiptCount}\n` +
      `🕐 در انتظار بررسی: ${report.pendingReviewCount}\n` +
      `✅ تأییدشده: ${report.approvedCount}\n` +
      `❌ ردشده: ${report.rejectedCount}\n\n` +
      `💰 مجموع مبالغ تأییدشده: ${report.approvedRevenue.toLocaleString("en-US")} تومان\n` +
      `🎟 توکن تأییدشده: ${report.approvedTokens.toLocaleString("en-US")}\n` +
      `🧾 تعداد تراکنش خرید: ${report.transactionCount}\n` +
      `🎟 توکن ثبت‌شده در دفتر: ${report.transactionTokens.toLocaleString("en-US")}\n\n` +
      reconciliation + "\n" +
      `درخواست بدون تراکنش: ${report.missingLedgerRequests.length}\n` +
      `ارجاع تکراری: ${report.duplicateTransactionRefs.length}\n` +
      `تراکنش بدون درخواست تأییدشده: ${report.orphanLedgerTransactions.length}\\n` +
      `مغایرت مالک یا تعداد توکن: ${report.mismatchedTransactions.length}`;

    await sendTelegramMessage(chatId, text, [
      [{ text: "🔄 بروزرسانی گزارش", callback_data: "admin_finance_report" }],
      [{ text: "💳 درخواست‌های پرداخت", callback_data: "admin_payments" }],
      [{ text: "🔙 پنل مدیریت", callback_data: "admin_panel" }],
      getHomeButton()
    ]);
  } catch (error) {
    logSafeError(console, "Admin finance report error", error);
    await sendTelegramMessage(chatId, "❌ دریافت گزارش مالی ممکن نشد.", [
      [{ text: "🔙 پنل مدیریت", callback_data: "admin_panel" }],
      getHomeButton()
    ]);
  }
}

async function showAdminPayments(chatId) {

  if (!isAdmin(chatId)) {
    await sendTelegramMessage(
      chatId,
      "⛔️ شما دسترسی مدیریت ندارید.",
      [
        getHomeButton()
      ]
    );
    return;
  }

  try {

    const sheets =
      await getGoogleSheets();

    const response =
      await sheets.spreadsheets.values.get({
        spreadsheetId:
          SPREADSHEET_ID,
        range:
          "درخواست پرداخت"
      });

    const values =
      response.data.values || [];

    const pendingRequests = [];

    for (
      let i = 1;
      i < values.length;
      i++
    ) {

      const row =
        values[i];

      const status =
        String(row[6] || "").trim();

      if (
        status === "در انتظار بررسی"
      ) {

        pendingRequests.push({
          rowNumber: i + 1,
          time: row[0] || "",
          telegramId: row[1] || "",
          name: row[2] || "بدون نام",
          packageName: row[3] || "",
          amount: Number(row[4] || 0),
          tokenAmount: Number(row[5] || 0),
          status: status,
          trackingCode: row[7] || "",
          receiptFileId: row[8] || ""
        });

      }

    }

    if (pendingRequests.length === 0) {

      await sendTelegramMessage(
        chatId,
        "💳 درخواست‌های پرداخت\n\n" +
        "✅ در حال حاضر هیچ درخواست پرداختی در انتظار بررسی نیست.",
        [
          [
            {
              text: "🔙 پنل مدیریت",
              callback_data: "admin_panel"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    await sendTelegramMessage(
      chatId,
      "💳 درخواست‌های پرداخت\n\n" +
      `📋 تعداد درخواست‌های در انتظار بررسی: ${pendingRequests.length}`,
      [
        [
          {
            text: "🔄 بروزرسانی",
            callback_data: "admin_payments"
          }
        ],
        [
          {
            text: "🔙 پنل مدیریت",
            callback_data: "admin_panel"
          }
        ],
        getHomeButton()
      ]
    );

    for (const request of pendingRequests) {

      const text =
        "💳 درخواست پرداخت\n\n" +
        `👤 نام: ${request.name}\n` +
        `🆔 شماره تلگرام: ${request.telegramId}\n` +
        `🎟 بسته: ${request.packageName}\n` +
        `🔢 تعداد توکن: ${request.tokenAmount}\n` +
        `💰 مبلغ: ${request.amount.toLocaleString("en-US")} تومان\n` +
        `🕐 زمان درخواست: ${request.time}\n` +
        `📌 ردیف شیت: ${request.rowNumber}`;

      if (request.receiptFileId) {

        await sendTelegramPhoto(
          chatId,
          request.receiptFileId,
          text,
          [
            [
              {
                text: "⏳ در انتظار بررسی",
                callback_data: `admin_payment_${request.rowNumber}`
              }
            ]
          ]
        );

      } else {

        await sendTelegramMessage(
          chatId,
          text +
          "\n\n⚠️ برای این درخواست رسید ثبت نشده است.",
          [
            [
              {
                text: "⏳ در انتظار بررسی",
                callback_data: `admin_payment_${request.rowNumber}`
              }
            ]
          ]
        );

      }

    }

  } catch (error) {

    logSafeError(console, "Admin payments error", error);

    await sendTelegramMessage(
      chatId,
      "❌ در دریافت درخواست‌های پرداخت مشکلی پیش آمد.",
      [
        [
          {
            text: "🔙 پنل مدیریت",
            callback_data: "admin_panel"
          }
        ],
        getHomeButton()
      ]
    );

  }

}

/* =========================
   جزئیات درخواست پرداخت
========================= */

async function showAdminPaymentDetail(chatId, rowNumber) {

  if (!isAdmin(chatId)) {
    await sendTelegramMessage(
      chatId,
      "⛔️ شما دسترسی مدیریت ندارید.",
      [
        getHomeButton()
      ]
    );
    return;
  }

  try {

    const sheets =
      await getGoogleSheets();

    const response =
      await sheets.spreadsheets.values.get({
        spreadsheetId: SPREADSHEET_ID,
        range: `درخواست پرداخت!A${rowNumber}:K${rowNumber}`
      });

    const rows =
      response.data.values || [];

    if (!rows.length) {

      await sendTelegramMessage(
        chatId,
        "❌ درخواست پرداخت پیدا نشد.",
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    const row = rows[0];

    const status =
      String(row[6] || "").trim();

    if (status !== "در انتظار بررسی") {

      await sendTelegramMessage(
        chatId,
        "⚠️ این درخواست دیگر در وضعیت انتظار بررسی نیست.\n\n" +
        `وضعیت فعلی: ${status || "نامشخص"}`,
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    const telegramId =
      row[1] || "";

    const name =
      row[2] || "بدون نام";

    const packageName =
      row[3] || "";

    const amount =
      Number(row[4] || 0);

    const tokenAmount =
      Number(row[5] || 0);

    const trackingCode =
      row[7] || "";

    const receiptFileId =
      row[8] || "";

    const time =
      row[0] || "";

    let text =
      "💳 بررسی درخواست پرداخت\n\n" +
      `👤 نام: ${name}\n` +
      `🆔 شماره تلگرام: ${telegramId}\n` +
      `🎟 بسته: ${packageName}\n` +
      `🔢 تعداد توکن: ${tokenAmount}\n` +
      `💰 مبلغ: ${amount.toLocaleString("en-US")} تومان\n` +
      `🕐 زمان درخواست: ${time}\n`;

    if (trackingCode) {
      text +=
        `🔖 کد پیگیری: ${trackingCode}\n`;
    }

    text +=
      `📌 ردیف شیت: ${rowNumber}`;

    const keyboard = [
      [
        {
          text: "✅ تأیید پرداخت",
          callback_data: `admin_approve_${rowNumber}`
        }
      ],
      [
        {
          text: "❌ رد پرداخت",
          callback_data: `admin_reject_${rowNumber}`
        }
      ],
      [
        {
          text: "🔙 درخواست‌های پرداخت",
          callback_data: "admin_payments"
        }
      ],
      getHomeButton()
    ];

    if (receiptFileId) {

      await sendTelegramPhoto(
        chatId,
        receiptFileId,
        text,
        keyboard
      );

    } else {

      await sendTelegramMessage(
        chatId,
        text +
        "\n\n⚠️ رسیدی برای این درخواست ثبت نشده است.",
        keyboard
      );

    }

  } catch (error) {

    logSafeError(console, "Admin payment detail error", error);

    await sendTelegramMessage(
      chatId,
      "❌ در دریافت جزئیات درخواست مشکلی پیش آمد.",
      [
        [
          {
            text: "🔙 درخواست‌های پرداخت",
            callback_data: "admin_payments"
          }
        ],
        getHomeButton()
      ]
    );

  }

}

/* =========================
   تأیید پرداخت
========================= */

async function approvePayment(chatId, rowNumber) {

  if (!isAdmin(chatId)) {

    await sendTelegramMessage(
      chatId,
      "⛔️ شما دسترسی مدیریت ندارید.",
      [
        getHomeButton()
      ]
    );

    return;
  }

  let approvalClaimed = false;
  let financialWriteStarted = false;

  const lockKey = String(rowNumber);

  if (paymentApprovalLocks.has(lockKey)) {

    await sendTelegramMessage(
      chatId,
      "⏳ این درخواست در حال پردازش است.",
      [
        [
          {
            text: "🔙 درخواست‌های پرداخت",
            callback_data: "admin_payments"
          }
        ],
        getHomeButton()
      ]
    );

    return;
  }

  paymentApprovalLocks.add(lockKey);

  try {

    const sheets =
      await getGoogleSheets();

    /*
      دریافت مجدد درخواست پرداخت
      برای جلوگیری از تأیید درخواست
      با وضعیت قدیمی
    */

    const requestResponse =
      await sheets.spreadsheets.values.get({
        spreadsheetId:
          SPREADSHEET_ID,
        range:
          `درخواست پرداخت!A${rowNumber}:K${rowNumber}`
      });

    const rows =
      requestResponse.data.values || [];

    if (!rows.length) {

      await sendTelegramMessage(
        chatId,
        "❌ درخواست پرداخت پیدا نشد.",
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    const row = rows[0];

    const status =
      String(row[6] || "").trim();

    /*
      فقط درخواست‌هایی که واقعاً
      در انتظار بررسی هستند قابل تأییدند.
    */

    if (status !== "در انتظار بررسی") {

      await sendTelegramMessage(
        chatId,

        "⚠️ این درخواست قبلاً تعیین تکلیف شده است.\n\n" +
        `وضعیت فعلی: ${status || "نامشخص"}`,

        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    const telegramId =
      String(row[1] || "").trim();

    const name =
      row[2] || "بدون نام";

    const packageName =
      row[3] || "";

    const tokenAmount =
      Number(row[5] || 0);

    if (!telegramId || !tokenAmount || tokenAmount <= 0) {

      throw new Error(
        "Invalid payment request data."
      );
    }

    // Legacy approvals may have updated the wallet and written a transaction
    // before failing to update the request status. Never credit those again.
    const transactionResponse = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: "تراکنش توکن"
    });
    const transactionValues = transactionResponse.data.values || [];
    const legacyTransaction = transactionValues.slice(1).some((transaction) =>
      String(transaction[2] || "").trim() === "خرید توکن" &&
      String(transaction[7] || "").trim() === String(rowNumber)
    );
    if (legacyTransaction) {
      await sendTelegramMessage(
        chatId,
        "⚠️ برای این درخواست قبلاً تراکنش ثبت شده است. برای جلوگیری از شارژ تکراری، عملیات متوقف شد و تطبیق کیف پول نیازمند بررسی است.",
        [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
      );
      return;
    }

    const claim = await paymentApprovalStore.claim({ rowNumber, telegramId, tokenAmount });
    if (claim.status !== "claimed") {
      const messages = {
        completed: "✅ این درخواست قبلاً با موفقیت پردازش شده است.",
        processing: "⏳ این درخواست هم‌اکنون در حال پردازش است.",
        wallet_busy: "⏳ درخواست دیگری برای کیف پول این کاربر در حال پردازش است.",
        needs_review: "⚠️ وضعیت یک تلاش قبلی مبهم است. برای جلوگیری از شارژ تکراری، این درخواست به بررسی دستی نیاز دارد."
      };
      await sendTelegramMessage(
        chatId,
        messages[claim.status] || "⚠️ امکان پردازش امن این درخواست وجود ندارد.",
        [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
      );
      return;
    }
    approvalClaimed = true;

    /*
      دریافت کیف پول کاربر
    */

    const walletResponse =
      await sheets.spreadsheets.values.get({
        spreadsheetId:
          SPREADSHEET_ID,
        range:
          "کیف پول"
      });

    const walletValues =
      walletResponse.data.values || [];

    let walletRow = -1;
    let oldBalance = 0;

    for (
      let i = 1;
      i < walletValues.length;
      i++
    ) {

      const walletRowData =
        walletValues[i];

      const walletTelegramId =
        String(
          walletRowData[0] || ""
        ).trim();

      if (
        walletTelegramId === telegramId
      ) {

        walletRow = i + 1;

        oldBalance =
          Number(
            walletRowData[2] || 0
          );

        break;
      }
    }

    /*
      اگر کیف پول وجود نداشته باشد،
      ایجاد می‌کنیم.
    */

    if (walletRow === -1) {

      await sheets.spreadsheets.values.append({
        spreadsheetId:
          SPREADSHEET_ID,

        range:
          "کیف پول",

        valueInputOption:
          "USER_ENTERED",

        insertDataOption:
          "INSERT_ROWS",

        requestBody: {
          values: [[
            telegramId,
            name,
            0,
            new Date()
          ]]
        }
      });

      /*
        بعد از ساخت کیف پول، دوباره
        شیت را می‌خوانیم تا شماره ردیف
        دقیق را داشته باشیم.
      */

      const newWalletResponse =
        await sheets.spreadsheets.values.get({
          spreadsheetId:
            SPREADSHEET_ID,
          range:
            "کیف پول"
        });

      const newWalletValues =
        newWalletResponse.data.values || [];

      for (
        let i = 1;
        i < newWalletValues.length;
        i++
      ) {

        const walletRowData =
          newWalletValues[i];

        const walletTelegramId =
          String(
            walletRowData[0] || ""
          ).trim();

        if (
          walletTelegramId === telegramId
        ) {

          walletRow = i + 1;
          oldBalance = 0;

          break;
        }
      }
    }

    if (walletRow === -1) {

      throw new Error(
        "Wallet row could not be found."
      );
    }

    const newBalance =
      oldBalance + tokenAmount;

    await paymentApprovalStore.markPhase({
      rowNumber,
      phase: "prepared",
      oldBalance,
      newBalance,
      walletRow
    });
    await paymentApprovalStore.markPhase({
      rowNumber,
      phase: "wallet_update_started",
      oldBalance,
      newBalance,
      walletRow
    });
    financialWriteStarted = true;

    /*
      افزایش موجودی کیف پول
    */

    await sheets.spreadsheets.values.update({

      spreadsheetId:
        SPREADSHEET_ID,

      range:
        `کیف پول!C${walletRow}:D${walletRow}`,

      valueInputOption:
        "USER_ENTERED",

      requestBody: {
        values: [[
          newBalance,
          new Date()
        ]]
      }

    });

    await paymentApprovalStore.markPhase({
      rowNumber,
      phase: "wallet_updated",
      oldBalance,
      newBalance,
      walletRow
    });

    /*
      ثبت تراکنش
    */

    await sheets.spreadsheets.values.append({

      spreadsheetId:
        SPREADSHEET_ID,

      range:
        "تراکنش توکن",

      valueInputOption:
        "USER_ENTERED",

      insertDataOption:
        "INSERT_ROWS",

      requestBody: {
        values: [[
          new Date(),
          telegramId,
          "خرید توکن",
          tokenAmount,
          oldBalance,
          newBalance,
          packageName,
          String(rowNumber)
        ]]
      }

    });

    await paymentApprovalStore.markPhase({
      rowNumber,
      phase: "transaction_logged",
      oldBalance,
      newBalance,
      walletRow
    });

    /*
      تغییر وضعیت درخواست پرداخت
    */

    await sheets.spreadsheets.values.update({

      spreadsheetId:
        SPREADSHEET_ID,

      range:
        `درخواست پرداخت!G${rowNumber}:K${rowNumber}`,

      valueInputOption:
        "USER_ENTERED",

      requestBody: {
        values: [[
          "تأیید شده",
          row[7] || "",
          row[8] || "",
          new Date(),
          "پرداخت توسط مدیر تأیید شد."
        ]]
      }

    });

    await paymentApprovalStore.complete({ rowNumber, newBalance });
    approvalClaimed = false;

    /*
      اطلاع به مدیر
    */

    await sendTelegramMessage(
      chatId,

      "✅ پرداخت با موفقیت تأیید شد.\n\n" +

      `👤 نام: ${name}\n` +
      `🆔 شماره تلگرام: ${telegramId}\n` +
      `🎟 بسته: ${packageName}\n` +
      `🔢 توکن اضافه‌شده: ${tokenAmount}\n` +
      `💰 موجودی قبلی: ${oldBalance}\n` +
      `💰 موجودی جدید: ${newBalance}`,

      [
        [
          {
            text: "🔙 درخواست‌های پرداخت",
            callback_data: "admin_payments"
          }
        ],
        getHomeButton()
      ]
    );

    /*
      اطلاع به کاربر
    */

    await sendTelegramMessage(
      telegramId,

      "🎉 پرداخت شما تأیید شد.\n\n" +

      `🎟 بسته: ${packageName}\n` +
      `➕ توکن اضافه‌شده: ${tokenAmount}\n\n` +
      `💰 موجودی جدید شما: ${newBalance} توکن\n\n` +
      "اکنون می‌توانید از توکن‌های خود استفاده کنید.",

      [
        [
          {
            text: "💰 کیف پول",
            callback_data: "wallet"
          }
        ],
        getHomeButton()
      ]
    );

  } catch (error) {

    if (approvalClaimed) {
      try {
        if (financialWriteStarted) {
          await paymentApprovalStore.markNeedsReview({
            rowNumber,
            phase: "approval_failed_after_write",
            reasonCode: error && error.code
          });
        } else {
          await paymentApprovalStore.markRetryable({
            rowNumber,
            phase: "approval_failed_before_write",
            reasonCode: error && error.code
          });
        }
      } catch (storeError) {
        logSafeError(console, "Payment idempotency state update error", storeError);
      }
    }

    logSafeError(console, "Approve payment error", error);

    await sendTelegramMessage(
      chatId,

      financialWriteStarted
        ? "⚠️ در میانه عملیات خطا رخ داد. ممکن است موجودی تغییر کرده باشد؛ درخواست برای جلوگیری از شارژ تکراری قفل و نیازمند بررسی دستی شده است."
        : "❌ عملیات پیش از تغییر موجودی متوقف شد و قابل تلاش مجدد است.",

      [
        [
          {
            text: "🔙 درخواست‌های پرداخت",
            callback_data: "admin_payments"
          }
        ],
        getHomeButton()
      ]
    );

  } finally {

    paymentApprovalLocks.delete(
      lockKey
    );

  }

}

/* =========================
   رد پرداخت
========================= */

async function rejectPayment(chatId, rowNumber) {
  if (!isAdmin(chatId)) {
    await sendTelegramMessage(chatId, "⛔️ شما دسترسی مدیریت ندارید.", [getHomeButton()]);
    return;
  }

  const lockKey = String(rowNumber);
  if (paymentRejectionLocks.has(lockKey)) {
    await sendTelegramMessage(chatId, "⏳ این درخواست در حال پردازش است.", [
      [{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }],
      getHomeButton()
    ]);
    return;
  }

  paymentRejectionLocks.add(lockKey);
  let decisionClaimed = false;
  let decisionWriteStarted = false;

  try {
    const sheets = await getGoogleSheets();
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `درخواست پرداخت!A${rowNumber}:K${rowNumber}`
    });
    const rows = response.data.values || [];

    if (!rows.length) {
      await sendTelegramMessage(chatId, "❌ درخواست پرداخت پیدا نشد.", [
        [{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }],
        getHomeButton()
      ]);
      return;
    }

    const row = rows[0];
    const status = String(row[6] || "").trim();
    if (status !== "در انتظار بررسی") {
      await sendTelegramMessage(
        chatId,
        "⚠️ این درخواست قبلاً تعیین تکلیف شده است.\n\n" +
        `وضعیت فعلی: ${status || "نامشخص"}`,
        [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
      );
      return;
    }

    const telegramId = String(row[1] || "").trim();
    const name = row[2] || "بدون نام";
    const packageName = row[3] || "";
    const tokenAmount = Number(row[5] || 0);
    if (!telegramId || !Number.isSafeInteger(tokenAmount) || tokenAmount <= 0) {
      throw new Error("Invalid payment rejection data.");
    }

    const transactionResponse = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: "تراکنش توکن"
    });
    const transactionValues = transactionResponse.data.values || [];
    const legacyTransaction = transactionValues.slice(1).some((transaction) =>
      String(transaction[2] || "").trim() === "خرید توکن" &&
      String(transaction[7] || "").trim() === String(rowNumber)
    );
    if (legacyTransaction) {
      await sendTelegramMessage(
        chatId,
        "⚠️ برای این درخواست قبلاً تراکنش ثبت شده است. رد یا تأیید مجدد متوقف شد و تطبیق مالی نیازمند بررسی دستی است.",
        [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
      );
      return;
    }

    const claim = await paymentApprovalStore.claim({ rowNumber, telegramId, tokenAmount });
    if (claim.status !== "claimed") {
      await sendTelegramMessage(
        chatId,
        claim.status === "needs_review"
          ? "⚠️ وضعیت یک تلاش قبلی مبهم است و نیازمند بررسی دستی است."
          : "⏳ این درخواست یا کیف پول کاربر در حال پردازش است یا قبلاً تعیین تکلیف شده است.",
        [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
      );
      return;
    }
    decisionClaimed = true;

    await paymentApprovalStore.markPhase({ rowNumber, phase: "rejection_started" });
    decisionWriteStarted = true;

    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID,
      range: `درخواست پرداخت!G${rowNumber}:K${rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [[
          "رد شده",
          row[7] || "",
          row[8] || "",
          new Date(),
          "پرداخت توسط مدیر رد شد."
        ]]
      }
    });

    await paymentApprovalStore.completeDecision({ rowNumber, decision: "rejected" });
    decisionClaimed = false;

    await sendTelegramMessage(
      chatId,
      "❌ پرداخت رد شد.\n\n" +
      `👤 نام: ${name}\n` +
      `🆔 شماره تلگرام: ${telegramId}\n` +
      `🎟 بسته: ${packageName}\n` +
      `🔢 تعداد توکن: ${tokenAmount}`,
      [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
    );

    await sendTelegramMessage(
      telegramId,
      "❌ درخواست پرداخت شما رد شد.\n\n" +
      `🎟 بسته: ${packageName}\n` +
      `🔢 تعداد توکن: ${tokenAmount}\n\n` +
      "در صورت تمایل می‌توانید دوباره درخواست افزایش موجودی ثبت کنید.",
      [
        [{ text: "💳 افزایش موجودی", callback_data: "buy_tokens" }],
        [{ text: "💰 کیف پول", callback_data: "wallet" }],
        getHomeButton()
      ]
    );
  } catch (error) {
    if (decisionClaimed) {
      try {
        if (decisionWriteStarted) {
          await paymentApprovalStore.markNeedsReview({
            rowNumber,
            phase: "rejection_failed_after_write",
            reasonCode: error && error.code
          });
        } else {
          await paymentApprovalStore.markRetryable({
            rowNumber,
            phase: "rejection_failed_before_write",
            reasonCode: error && error.code
          });
        }
      } catch (storeError) {
        logSafeError(console, "Payment rejection idempotency state update error", storeError);
      }
    }

    logSafeError(console, "Reject payment error", error);
    await sendTelegramMessage(
      chatId,
      decisionWriteStarted
        ? "⚠️ هنگام رد پرداخت خطا رخ داد. وضعیت نهایی مبهم است و نیازمند بررسی دستی است."
        : "❌ رد پرداخت پیش از تغییر وضعیت متوقف شد و قابل تلاش مجدد است.",
      [[{ text: "🔙 درخواست‌های پرداخت", callback_data: "admin_payments" }], getHomeButton()]
    );
  } finally {
    paymentRejectionLocks.delete(lockKey);
  }
}

/* =========================
   پردازش دکمه‌ها
========================= */

async function processCallback(
  callback
) {

  const chatId =
    callback.message.chat.id;

  if (!isPrivateTelegramChat(callback.message.chat)) {
    try {
      await fetch(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            callback_query_id: callback.id,
            show_alert: true,
            text: "برای استفاده از امکانات ربات، گفت‌وگوی خصوصی را باز کنید."
          })
        }
      );
    } catch (error) {
      logSafeError(console, "Callback acknowledgement error", error);
    }
    return;
  }

  const data =
    callback.data;

  if (callback.from) {
    const currentState =
      userStates.get(chatId) || {};

    currentState.telegramUser =
      callback.from;

    userStates.set(
      chatId,
      currentState
    );
  }
  
  /* تأیید کلیک دکمه */

  try {

    await fetch(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`,

      {
        method: "POST",

        headers: {
          "Content-Type": "application/json"
        },

        body: JSON.stringify({
          callback_query_id:
            callback.id
        })

      }
    );

  } catch (error) {

    logSafeError(console, "Callback acknowledgement error", error);

  }


  /* =========================
     منوی اصلی
  ========================= */

  if (data === "main_menu") {

    userStates.delete(chatId);

    await sendTelegramMessage(

      chatId,

      "🎬 کلوپ سفید | OXIW\n\n" +
      "به کلوپ سفید خوش آمدید.\n\n" +
      "چه کاری می‌خواهید انجام دهید؟",

      getMainKeyboard(chatId)

    );

    return;
  }

  /* =========================
     پنل مدیریت
  ========================= */

  if (data === "admin_panel") {

    if (!isAdmin(chatId)) {
      await sendTelegramMessage(
        chatId,
        "⛔️ شما دسترسی مدیریت ندارید.",
        [
          getHomeButton()
        ]
      );
      return;
    }

    await sendTelegramMessage(
      chatId,
      "👨‍💼 پنل مدیریت\n\n" +
      "از بخش‌های زیر انتخاب کنید:",
      [
        [
          {
            text: "💳 درخواست‌های پرداخت",
            callback_data: "admin_payments"
          }
        ],
        [
          {
            text: "📊 گزارش مالی",
            callback_data: "admin_finance_report"
          }
        ],
        getHomeButton()
      ]
    );

    return;
  }

  /* =========================
     درخواست‌های پرداخت مدیریت
  ========================= */

  if (data === "admin_finance_report") {

    await showAdminFinanceReport(chatId);

    return;
  }

  if (data === "admin_payments") {

    await showAdminPayments(chatId);

    return;
  }

  /* =========================
     جزئیات درخواست پرداخت
  ========================= */

  if (data.startsWith("admin_payment_")) {

    if (!isAdmin(chatId)) {

      await sendTelegramMessage(
        chatId,
        "⛔️ شما دسترسی مدیریت ندارید.",
        [
          getHomeButton()
        ]
      );

      return;
    }

    const rowNumber =
      Number(
        data.replace("admin_payment_", "")
      );

    if (!Number.isInteger(rowNumber) || rowNumber < 2) {

      await sendTelegramMessage(
        chatId,
        "❌ شناسه درخواست نامعتبر است.",
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    await showAdminPaymentDetail(
      chatId,
      rowNumber
    );

    return;
  }

  /* =========================
     تأیید پرداخت
  ========================= */

  if (data.startsWith("admin_approve_")) {

    if (!isAdmin(chatId)) {

      await sendTelegramMessage(
        chatId,
        "⛔️ شما دسترسی مدیریت ندارید.",
        [
          getHomeButton()
        ]
      );

      return;
    }

    const rowNumber =
      Number(
        data.replace("admin_approve_", "")
      );

    if (
      !Number.isInteger(rowNumber) ||
      rowNumber < 2
    ) {

      await sendTelegramMessage(
        chatId,
        "❌ شناسه درخواست نامعتبر است.",
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    await approvePayment(
      chatId,
      rowNumber
    );

    return;
  }

    /* =========================
     رد پرداخت
  ========================= */

  if (data.startsWith("admin_reject_")) {

    if (!isAdmin(chatId)) {

      await sendTelegramMessage(
        chatId,
        "⛔️ شما دسترسی مدیریت ندارید.",
        [
          getHomeButton()
        ]
      );

      return;
    }

    const rowNumber =
      Number(
        data.replace("admin_reject_", "")
      );

    if (
      !Number.isInteger(rowNumber) ||
      rowNumber < 2
    ) {

      await sendTelegramMessage(
        chatId,
        "❌ شناسه درخواست نامعتبر است.",
        [
          [
            {
              text: "🔙 درخواست‌های پرداخت",
              callback_data: "admin_payments"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }

    await rejectPayment(
      chatId,
      rowNumber
    );

    return;
  }
  
  /* =========================
   کیف پول
========================= */

if (data === "wallet") {

  const state =
    userStates.get(chatId) || {};

  const telegramUser =
    state.telegramUser ||
    callback.from ||
    {};

  try {

    const wallet =
      await getOrCreateWallet(
        chatId,
        telegramUser
      );

    await sendTelegramMessage(
      chatId,

      "💰 کیف پول شما\n\n" +
      `موجودی فعلی: ${wallet.balance} توکن\n\n` +
      "🎬 هر دانلود = 1 توکن",

      [
        [
          {
            text: "💳 افزایش موجودی",
            callback_data: "buy_tokens"
          }
        ],
        getHomeButton()
      ]
    );

  } catch (error) {

    logSafeError(console, "Wallet error", error);

    await sendTelegramMessage(
      chatId,
      "❌ در دریافت اطلاعات کیف پول مشکلی پیش آمد.",
      [
        getHomeButton()
      ]
    );
  }

  return;
}

/* =========================
   انتخاب بسته توکن
========================= */

if (data === "buy_tokens") {

  await sendTelegramMessage(
    chatId,

    "💳 افزایش موجودی\n\n" +
    "بسته موردنظر خود را انتخاب کنید:",

[
  [
    {
      text: "🎟 5 توکن — 40,000 تومان",
      callback_data: "token_package_5"
    },
    {
      text: "🎟 10 توکن — 80,000 تومان",
      callback_data: "token_package_10"
    }
  ],
  [
    {
      text: "🎟 15 توکن — 120,000 تومان",
      callback_data: "token_package_15"
    },
    {
      text: "🎟 20 توکن — 160,000 تومان",
      callback_data: "token_package_20"
    }
  ],
  [
    {
      text: "🎟 50 توکن — 400,000 تومان",
      callback_data: "token_package_50"
    },
    {
      text: "🎟 100 توکن — 800,000 تومان",
      callback_data: "token_package_100"
    }
  ],
  [
    {
      text: "🔙 بازگشت به کیف پول",
      callback_data: "wallet"
    }
  ],
  getHomeButton()
]
  );

  return;
}

/* =========================
   ثبت درخواست خرید توکن
========================= */

if (data.startsWith("token_package_")) {

  const tokenAmount =
    Number(
      data.replace("token_package_", "")
    );

  const validPackages = [
    5,
    10,
    15,
    20,
    50,
    100
  ];

  if (!validPackages.includes(tokenAmount)) {

    await sendTelegramMessage(
      chatId,
      "❌ بسته انتخابی معتبر نیست.",
      [
        getHomeButton()
      ]
    );

    return;
  }

  const pricePerToken = 8000;

  const baseAmount =
    tokenAmount * pricePerToken;

  const telegramUser =
    callback.from || {};

  const telegramId =
    telegramUser.id
      ? String(telegramUser.id)
      : String(chatId);

  const name =
    [
      telegramUser.first_name,
      telegramUser.last_name
    ]
      .filter(Boolean)
      .join(" ")
      .trim() || "مهمان";

  const packageName =
    `${tokenAmount} توکن`;

  const paymentDetails = getPaymentDetails();
  if (!paymentDetails) {
    await sendTelegramMessage(
      chatId,
      "⚠️ اطلاعات حساب مقصد هنوز در تنظیمات امن ربات ثبت نشده است. درخواست پرداخت ایجاد نشد.",
      [getHomeButton()]
    );
    return;
  }

  try {

    const sheets =
      await getGoogleSheets();

    /*
      دریافت درخواست‌های پرداخت قبلی
      برای جلوگیری از تکراری شدن مبلغ
    */

    const response =
      await sheets.spreadsheets.values.get({
        spreadsheetId:
          SPREADSHEET_ID,
        range:
          "درخواست پرداخت"
      });

    const values =
      response.data.values || [];

    const usedAmounts =
      new Set();

    /*
      ستون مبلغ = ستون 5
      فقط درخواست‌های پرداختی که هنوز
      تعیین تکلیف نشده‌اند بررسی می‌شوند.
    */

    for (
      let i = 1;
      i < values.length;
      i++
    ) {

      const row =
        values[i];

      const status =
        String(row[6] || "").trim();

      const existingAmount =
        Number(row[4] || 0);

      if (
        existingAmount &&
        (
          status === "در انتظار رسید" ||
          status === "در انتظار بررسی"
        )
      ) {

        usedAmounts.add(
          existingAmount
        );
      }
    }

    /*
      ساخت مبلغ یونیک
      عدد اضافه بین 101 تا 999 تومان
    */

    let uniqueCode;
    let amount;
    let attempts = 0;

    do {

      uniqueCode =
        Math.floor(
          Math.random() * 899
        ) + 101;

      amount =
        baseAmount +
        uniqueCode;

      attempts++;

    } while (
      usedAmounts.has(amount) &&
      attempts < 100
    );

    /*
      اگر به هر دلیل مبلغ یونیک پیدا نشد
    */

    if (usedAmounts.has(amount)) {

      throw new Error(
        "Unable to generate unique payment amount."
      );
    }

    /*
      ثبت درخواست پرداخت
    */

    await sheets.spreadsheets.values.append({

      spreadsheetId:
        SPREADSHEET_ID,

      range:
        "درخواست پرداخت",

      valueInputOption:
        "USER_ENTERED",

      insertDataOption:
        "INSERT_ROWS",

      requestBody: {

        values: [[

          new Date(),

          telegramId,

          name,

          packageName,

          amount,

          tokenAmount,

          "در انتظار رسید",

          "",

          "",

          "",

          ""

        ]]

      }

    });

    /*
      ارسال مبلغ اختصاصی به کاربر
    */

    await sendTelegramMessage(

      chatId,

      "💳 درخواست خرید توکن ثبت شد.\n\n" +

      `🎟 بسته: ${packageName}\n` +

      `💰 مبلغ قابل پرداخت: ${amount.toLocaleString("en-US")} تومان\n\n` +

      "⚠️ لطفاً دقیقاً همین مبلغ را واریز کنید.\n\n" +

      "لطفاً مبلغ را به کارت زیر واریز کنید و " +
      "سپس تصویر رسید پرداخت را ارسال کنید.\n\n" +

      "💳 شماره کارت:\n" +
      formatCardNumber(paymentDetails.cardNumber) + "\n" +
      "👤 به نام: " + paymentDetails.accountHolder,

      [

        [
          {
            text: "📎 ارسال رسید",
            callback_data: "send_payment_receipt"
          }
        ],

        [
          {
            text: "💰 کیف پول",
            callback_data: "wallet"
          }
        ],

        getHomeButton()

      ]

    );

  } catch (error) {

    logSafeError(console, "Token purchase request error", error);

    await sendTelegramMessage(

      chatId,

      "❌ در ثبت درخواست پرداخت مشکلی پیش آمد.\n\n" +
      "لطفاً دوباره تلاش کنید.",

      [
        getHomeButton()
      ]

    );

  }

  return;
}
  
  /* =========================
     جستجوی فیلم
  ========================= */

  if (data === "search_movie") {
    await sendTelegramMessage(chatId, "محدوده جستجوی فیلم را انتخاب کنید:", [
      [{ text: "همه کشورها", callback_data: "search_movie_all" }],
      [
        { text: "🇮🇷 ایرانی", callback_data: "search_movie_iranian" },
        { text: "🌍 خارجی", callback_data: "search_movie_foreign" }
      ],
      getHomeButton()
    ]);
    return;
  }

  if (["search_movie_all", "search_movie_iranian", "search_movie_foreign"].includes(data)) {
    const origin = data.endsWith("_iranian") ? "iranian" : data.endsWith("_foreign") ? "foreign" : undefined;
    userStates.set(chatId, { mode: "search_movie", origin });
    await sendTelegramMessage(chatId, "🔍 نام فیلم موردنظرتان را وارد کنید:", [getHomeButton()]);
    return;
  }

  if (data === "search_series") {
    await sendTelegramMessage(chatId, "محدوده جستجوی سریال را انتخاب کنید:", [
      [{ text: "همه کشورها", callback_data: "search_series_all" }],
      [
        { text: "🇮🇷 ایرانی", callback_data: "search_series_iranian" },
        { text: "🌍 خارجی", callback_data: "search_series_foreign" }
      ],
      getHomeButton()
    ]);
    return;
  }

  if (["search_series_all", "search_series_iranian", "search_series_foreign"].includes(data)) {
    const origin = data.endsWith("_iranian") ? "iranian" : data.endsWith("_foreign") ? "foreign" : undefined;
    userStates.set(chatId, { mode: "search_series", origin });
    await sendTelegramMessage(chatId, "📺 نام سریال موردنظرتان را وارد کنید:", [getHomeButton()]);
    return;
  }


  /* =========================
     جدیدها
  ========================= */

  if (data === "new_movies") {

    await sendTelegramMessage(

      chatId,

      "🆕 بخش تازه‌ها پس از ثبت و یکپارچه‌سازی زمان انتشار محتوا فعال می‌شود.",

      [
        getHomeButton()
      ]

    );

    return;
  }


  /* =========================
     راهنما
  ========================= */

  if (data === "help") {

    await sendTelegramMessage(

      chatId,

      "ℹ️ راهنمای OXIW\\n\\n" +
      "🎬 برای جست‌وجوی فیلم یا سریال، از گزینه‌های مربوط در منوی اصلی استفاده کنید.\\n\\n" +
      "🎲 پیشنهاد تصادفی و ⭐ پیشنهادهای منتخب کلوپ سفید در دسترس هستند.",

      [
        getHomeButton()
      ]

    );

    return;
  }


  /* =========================
     پیشنهاد تصادفی
  ========================= */

 if (data === "random_movie") {
    await sendTelegramMessage(
      chatId,
      "🎲 چه نوع محتوایی را برای پیشنهاد تصادفی می‌خواهید؟",
      [
        [
          { text: "🎬 فیلم خارجی", callback_data: "random_cinema" },
          { text: "📺 سریال خارجی", callback_data: "random_series" }
        ],
        getHomeButton()
      ]
    );
    return;
  }

  if (data === "random_cinema" || data === "random_series") {
    const kind = data === "random_cinema" ? "movie" : "series";
    try {
      const item = await catalogClient.getRandomItem({ kind, origin: "foreign" });
      if (!item) {
        await sendTelegramMessage(
          chatId,
          "در حال حاضر محتوای منتشرشده‌ای برای این پیشنهاد پیدا نشد.",
          [getHomeButton()]
        );
        return;
      }
      if (kind === "movie") {
        await showMovie(chatId, item, true, "random_cinema");
      } else {
        await showSeries(chatId, item, true, "random_series");
      }
    } catch (error) {
      logSafeError(console, "Random catalog recommendation failed", error);
      await sendTelegramMessage(
        chatId,
        "دریافت پیشنهاد تصادفی با مشکل روبه‌رو شد. لطفاً کمی بعد دوباره تلاش کن.",
        [getHomeButton()]
      );
    }
    return;
  }

  /* =========================
     پیشنهاد کلوپ
  ========================= */

  if (data === "club_recommend") {

  await sendTelegramMessage(
    chatId,

    "⭐ پیشنهاد کلوپ سفید\n\n" +
    "چه نوع محتوایی می‌خواهید؟",

    [
      [
        {
          text: "🎬 سینمایی خارجی",
          callback_data: "recommend_cinema"
        }
      ],
      [
        {
          text: "📺 سریال خارجی",
          callback_data: "recommend_series"
        }
      ],
      getHomeButton()
    ]

  );

  return;
}

  /* =========================
     پیشنهاد سینمایی کلوپ سفید
  ========================= */

  if (data === "recommend_cinema") {

    await recommendCinema(
      chatId
    );

    return;
  }


  /* =========================
     پیشنهاد سریال کلوپ سفید
  ========================= */

  if (data === "recommend_series") {

    await recommendSeries(
      chatId
    );

    return;
  }

/* =========================
   پیشنهاد بعدی سریال
========================= */

if (data === "recommend_next_series") {

  await recommendSeries(
    chatId
  );

  return;
}
  
/* =========================
   انتخاب سریال
========================= */

if (
  data.startsWith("series_")
) {

  const index =
    Number(
      data.replace("series_", "")
    );


  const state =
    userStates.get(chatId);


  if (
    !state ||
    !state.results ||
    !state.results[index]
  ) {

    await sendTelegramMessage(

      chatId,

      "⚠️ این نتیجه دیگر در دسترس نیست.\n\n" +
      "لطفاً دوباره جستجو کنید.",

      [
        getHomeButton()
      ]

    );

    return;
  }


  const series =
    state.results[index];


  userStates.set(

    chatId,

    {
      ...state,
      selectedSeries: series
    }

  );


  await showSeries(
    chatId,
    series
  );


  return;
}

/* =========================
   پیشنهاد بعدی سینمایی
========================= */

if (data === "recommend_next_cinema") {

  await recommendCinema(
    chatId
  );

  return;
}

/* =========================
   دانلود فیلم
========================= */

if (data === "download_movie") {

  const state =
    userStates.get(chatId) || {};

  const movie =
    state.selectedMovie;


  if (!movie) {

    await sendTelegramMessage(
      chatId,

      "⚠️ فیلم انتخاب‌شده دیگر در دسترس نیست.\n\n" +
      "لطفاً دوباره فیلم را جستجو کنید.",

      [
        getHomeButton()
      ]
    );

    return;
  }


  try {

    /* =========================
       بررسی موجودی
    ========================= */

    const balance =
      await getWalletBalance(
        chatId,
        callback.from || state.telegramUser || {}
      );


    if (balance < 1) {

      await sendTelegramMessage(
        chatId,

        "❌ موجودی توکن شما کافی نیست.\n\n" +
        "🎬 هزینه هر دانلود: ۱ توکن\n" +
        `💰 موجودی فعلی: ${balance} توکن`,

        [
          [
            {
              text: "💳 افزایش موجودی",
              callback_data: "buy_tokens"
            }
          ],
          [
            {
              text: "💰 کیف پول",
              callback_data: "wallet"
            }
          ],
          getHomeButton()
        ]
      );

      return;
    }


    /* =========================
       ساخت Token دانلود
    ========================= */

    const downloadToken =
      await createDownloadToken(
        chatId,
        movie
      );


    const downloadUrl =
      `https://t.me/${DOWNLOAD_BOT_USERNAME}?start=${downloadToken}`;


    await sendTelegramMessage(
      chatId,

      "🎬 لینک دانلود فیلم آماده شد.\n\n" +
      "⏳ این لینک تا ۵ دقیقه معتبر است.\n" +
      "🎟 هزینه دانلود: ۱ توکن\n\n" +
      "برای دریافت فیلم روی دکمه زیر بزنید.",

      [
        [
          {
            text: "⬇️ دریافت فیلم",
            url: downloadUrl
          }
        ],
        [
          {
            text: "💰 کیف پول",
            callback_data: "wallet"
          }
        ],
        getHomeButton()
      ]
    );

  } catch (error) {

    logSafeError(console, "Download link creation error", error);

    await sendTelegramMessage(
      chatId,

      "❌ در آماده‌سازی لینک دانلود مشکلی پیش آمد.\n\n" +
      "لطفاً دوباره تلاش کنید.",

      [
        getHomeButton()
      ]
    );
  }

  return;
}
  
  /* =========================
     انتخاب فیلم
  ========================= */

  if (
    data.startsWith("movie_")
  ) {

    const index =
      Number(
        data.replace("movie_", "")
      );


    const state =
      userStates.get(chatId);


    if (
      !state ||
      !state.results ||
      !state.results[index]
    ) {

      await sendTelegramMessage(

        chatId,

        "⚠️ این نتیجه دیگر در دسترس نیست.\n\n" +
        "لطفاً دوباره جستجو کنید.",

        [
          getHomeButton()
        ]

      );

      return;
    }


    const movie =
      state.results[index];


    userStates.set(

      chatId,

      {
        ...state,
        selectedMovie: movie
      }

    );


    await showMovie(
      chatId,
      movie
    );


    return;
  }


  /* =========================
     بازگشت به نتایج
  ========================= */

  if (data === "back_results") {

    const state =
      userStates.get(chatId);


    if (
      !state ||
      !state.results
    ) {

      await sendTelegramMessage(

        chatId,

        "نتایج قبلی دیگر در دسترس نیست.\n\n" +
        "لطفاً دوباره جستجو کنید.",

        [
          getHomeButton()
        ]

      );

      return;
    }


    const keyboard =
      state.results.map(
        (movie, index) => {

          const title =
            movie["اسم فیلم"] ||
            "بدون نام";


          const year =
            movie["سال"]
              ? ` — ${movie["سال"]}`
              : "";


          return [
            {
              text:
                `${index + 1}. ${title}${year}`,

              callback_data:
                `movie_${index}`
            }
          ];

        }
      );


    keyboard.push(
      getHomeButton()
    );


    await sendTelegramMessage(

      chatId,

      "🎬 نتایج جستجو:\n\n" +
      "فیلم موردنظر را انتخاب کنید:",

      keyboard

    );

    return;
  }

/* =========================
   بازگشت به نتایج سریال
========================= */

if (
  data === "back_series_results"
) {

  const state =
    userStates.get(chatId);


  if (
    !state ||
    !state.results
  ) {

    await sendTelegramMessage(

      chatId,

      "نتایج قبلی دیگر در دسترس نیست.\n\n" +
      "لطفاً دوباره جستجو کنید.",

      [
        getHomeButton()
      ]

    );

    return;
  }


  const keyboard =
    state.results.map(
      (series, index) => {

        const title =
          series["اسم فیلم"] ||
          "بدون نام";


        const year =
          series["سال"]
            ? ` — ${series["سال"]}`
            : "";


        return [
          {
            text:
              `${index + 1}. ${title}${year}`,

            callback_data:
              `series_${index}`
          }
        ];

      }
    );


  keyboard.push(
    getHomeButton()
  );


  await sendTelegramMessage(

    chatId,

    "📺 نتایج جستجوی سریال:\n\n" +
    "سریال موردنظر را انتخاب کنید:",

    keyboard

  );

  return;
}
  
}


/* =========================
   Webhook
========================= */

app.get(
  "/",
  (req, res) => {

    res
      .status(200)
      .send(
        "OXIW Telegram Bot OK"
      );

  }
);


registerTelegramWebhook(
  app,
  express,
  TELEGRAM_WEBHOOK_SECRET,
  async (req, res) => {

    /* پاسخ فوری به Telegram */

    res
      .status(200)
      .send("OK");


    try {

      if (
        req.body.callback_query
      ) {

        await processCallback(
          req.body.callback_query
        );

      }


      if (
        req.body.message
      ) {

        await processMessage(
          req.body.message
        );

      }

    } catch (error) {

      logSafeError(console, "Bot error", error);

    }

  }
);


