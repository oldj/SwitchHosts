<div align="center" markdown="1">
  <sup>شكر خاص لـ:</sup>
  <br>
  <a href="https://go.warp.dev/SwitchHosts">
    <img alt="برعاية Warp" width="400" src="https://github.com/user-attachments/assets/bb4a0222-12bf-4c79-bb80-a8ed4672b801" />
  </a>

### [Warp، الطرفية الذكية للمطورين](https://go.warp.dev/SwitchHosts)

[متاح على MacOS و Linux و Windows](https://go.warp.dev/SwitchHosts)<br>

</div>

---

# SwitchHosts

أداة لإدارة ملفات hosts والتبديل بينها بسهولة، مبنية باستخدام [Tauri](https://tauri.app/) و [React](https://react.dev/).

[الصفحة الرئيسية](https://switchhosts.app) · [English](README.md) · [简体中文](README.zh_hans.md) · [繁體中文](README.zh_hant.md) · [Polski](README.pl.md) · [Türkçe](README.tr.md)

<img src="./screenshots/switchhosts-light.png" alt="لقطة شاشة لـ SwitchHosts" width="978">

## الميزات

- تنظيم ملفات hosts المحلية والبعيدة في مجموعات ومجلدات
- التبديل بين ملفات hosts من النافذة الرئيسية أو صينية النظام
- التحرير مع تلوين الصياغة (syntax highlighting) والبحث والاستبدال
- تحديث ملفات hosts البعيدة تلقائياً؛ واستيراد وتصدير النسخ الاحتياطية

## التنزيل

احصل على SwitchHosts من [GitHub Releases](https://github.com/oldj/SwitchHosts/releases)، أو ثبّته على Windows باستخدام [Chocolatey](https://community.chocolatey.org/packages/switchhosts): `choco install switchhosts`.

## التوثيق والتطوير

راجع [الدليل](docs/guide.md) (بالإنجليزية) لتحرير ملفات hosts، والنسخ الاحتياطية، وواجهة HTTP API المحلية، ومتطلبات البناء.

```bash
npm install
npm run tauri:dev    # التطوير
npm run tauri:build  # نسخة الإنتاج
```

## حقوق النشر

SwitchHosts برنامج مجاني ومفتوح المصدر، صادر بموجب رخصة [Apache License](./LICENSE).
