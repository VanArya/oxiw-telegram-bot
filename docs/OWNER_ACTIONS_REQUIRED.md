# اقدامات لازم از سمت مالک OXIW

این سند فقط مواردی را فهرست می‌کند که به‌دلیل دسترسی، مالکیت، داده حساس یا تصمیم زیرساختی خارج از دسترسی فعلی مخازن و Render، نیازمند اقدام مالک هستند. هیچ‌یک از موارد زیر با حدس یا تغییر ناخواسته Production جایگزین نمی‌شود.

## ۱. رفع دسترسی Firestore برای دو ربات — اولویت بحرانی

### شواهد
- Main Bot و Download Bot در مسیر `/health/live` پاسخ ۲۰۰ می‌دهند.
- هر دو در `/health/ready` پاسخ ۵۰۳ می‌دهند.
- لاگ تفکیک‌شده هر دو، `stage=firestore_access` و gRPC code برابر 7 را نشان می‌دهد؛ این کد به `PERMISSION_DENIED` مربوط است.
- Catalog Core در همان زمان Ready بوده است؛ بنابراین Service Accountهای مورد استفاده احتمالاً مجوزهای یکسانی ندارند یا به پروژه/دیتابیس متفاوتی اشاره می‌کنند.

### اقدام
1. در Render، بخش Secret Files/Environment هر دو ربات را بررسی کن و فقط این اطلاعات غیرمحرمانه را استخراج کن:
   - `client_email` از فایل Service Account
   - `project_id`
   - شناسه Database مورد استفاده، اگر صریحاً تنظیم شده است
2. تأیید کن Main Bot و Download Bot برای کالکشن‌های مشترک کیف پول و قفل مالی به یک Google Cloud Project و یک Firestore Database متصل‌اند.
3. در Google Cloud Console → IAM & Admin → IAM، برای Service Account صحیح در پروژه صحیح نقش `Cloud Datastore User` با شناسه `roles/datastore.user` را اعطا کن. اگر سیاست سازمانی Custom Role می‌خواهد، مجوزهای لازم را با حداقل سطح دسترسی تعریف کن.
4. فعال بودن Firestore API و وجود Database هدف را بررسی کن.
5. پس از اعمال تغییر، فقط اطلاع بده تا Smoke Test زنده تکرار شود.

**مهم:** فایل JSON کامل Service Account، مقدار `private_key`، Token یا Secret را در چت یا GitHub قرار نده. فقط `client_email` و `project_id` برای تطبیق کافی‌اند. از `Owner` یا `Editor` برای رفع سریع مشکل استفاده نکن.

مرجع رسمی: [Firestore IAM roles and permissions](https://docs.cloud.google.com/iam/docs/roles-permissions/firestore).

## ۲. دریافت سورس فعال Google Apps Script

Snapshotهای `Code.js` و `Index.html` موجود در Library مربوط به ۱۴ نوامبر ۲۰۲۶ هستند و فعال‌بودن آن‌ها در Deployment فعلی اثبات نشده است.

برای مهاجرت بدون حذف قابلیت:
1. در Apps Script Editor، همان پروژه‌ای را باز کن که Web App فعلی سایت از آن منتشر شده است.
2. تمام فایل‌های `.gs` و `.html` و فایل `appsscript.json` را Export کن.
3. شناسه/نسخه Deployment فعال و فهرست Libraryهای استفاده‌شده را همراه فایل‌ها ثبت کن.
4. نام Script Properties موردنیاز را فهرست کن، اما مقدار Secretها را Export یا ارسال نکن.
5. فایل‌ها را به‌صورت ZIP یا جداگانه در گفتگو بارگذاری کن.

بدون نسخه فعال، نمی‌توان تضمین کرد که تمام رفتارهای سایت قدیمی در Frontend جدید حفظ شده‌اند.

## ۳. دریافت سورس Android

در مخازن قابل‌دسترسی فعلی APK وجود دارد، اما پروژه قابل‌ساخت Android شناسایی نشده است.

موارد موردنیاز:
- سورس کامل Gradle project
- فایل‌های Kotlin/Java و منابع UI
- تنظیمات Gradle و نسخه SDK
- توضیح روش امضای Release

Keystore و رمز آن را در مخزن عمومی یا گفتگو بارگذاری نکن؛ برای آن باید مسیر Secret امن جداگانه تعریف شود.

## ۴. Bootstrap نخستین مدیر پنل

- متغیر `CATALOG_ADMIN_OWNER_UID` در Render وجود دارد، اما به‌تنهایی Bootstrap را فعال نمی‌کند.
- مسیر ایجاد مدیر اول به Trusted Actor و تأییدکننده مستقل نیاز دارد و هنوز در Runtime عملیاتی متصل نشده است.
- مالک باید حساب Google موردنظر برای مدیر اول و هویت تأییدکننده مستقل را تأیید کند.
- تا آن زمان، Bootstrap به‌صورت fail-closed باقی می‌ماند و هیچ مدیر پیش‌فرضی ایجاد نمی‌شود.

## ۵. ایجاد محیط Staging سایت

- Blueprint فایل `render.staging.yaml` در مخزن `VanArya/Oxiw` آماده است، اما سرویس ایجاد نشده است.
- در حساب Render یک Workspace قابل‌مشاهده است؛ پیش از ایجاد سرویس باید مالک صریحاً تأیید کند که همان Workspace استفاده شود.
- Render Free دارای ۷۵۰ ساعت اجرای مشترک در هر Workspace در ماه است. ایجاد Web Service رایگان جدید ممکن است سهمیه مشترک را مصرف کند و در صورت اتمام سهمیه، سرویس‌های Free دیگر نیز تعلیق شوند.
- پیش از ایجاد Staging، مصرف فعلی را در Render Dashboard بررسی کن. در صورت نبود ظرفیت، باید درباره سرویس Static، میزبان دیگر یا پلن پولی تصمیم گرفته شود.

هیچ سرویس، دامنه یا هزینه جدیدی بدون تأیید صریح ایجاد نمی‌شود.
