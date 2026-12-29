# CamBench

Beckhoff TwinCAT 3 (`Tc2_MC2_Camming`) için **ücretsiz, kurulumsuz, tek dosya** elektronik kam (Cam Table) tasarım ve ST kod üretim aracı — paralı TE1510 CAM Design Tool'a ihtiyaç duymadan **sınırsız sayıda** kam tablosu oluşturun.

## Neler Var?
- **Sınırsız Cam Tablosu & Overlay Karşılaştırma:** Tek projede istediğiniz kadar `CamTableID` oluşturun, birden fazla slave eğrisini üst üste görerek hizalayın.
- **VDI 2143 & TwinCAT 3 Hareket Kanunları (1:1 Uyumlu):** `POLYNOM1`, `POLYNOM3`, `POLYNOM3_VV`, `POLYNOM5`, `POLYNOM5_MM` *(TwinCAT Automatic)*, `POLYNOM7_MM` *(Jerk kontrollü)*, `SINUSLINIE`, `MODSINUSLINIE`, `BESTEHORN`, `BESCHLTRAPEZ`, `SPLINE_NATURAL`, `SPLINE_PERIODIC`.
- **Tam Dinamik Kontrol & 4 Senkronize Grafik:** Her nokta için `MasterPos`, `SlavePos`, `SlaveVelo (Y')`, `SlaveAcc (Y'')`, `SlaveJerk (Y''')` ayarı; canlı Pozisyon ($s$), Hız ($v$), İvme ($a$) ve Jerk ($j$) grafikleri; nokta sürükle-bırak ve çift tıkla ekleme.
- **Fiziksel Limit & C0/C1/C2 Süreklilik Denetimi:** Master hızını ($v_m$) ve motor limitlerini (`Vlim`, `Alim`, `Jlim`) girin; limit aşımları ve hız/ivme sıçramaları anında işaretlenir.
- **Hazır Endüstriyel Şablonlar:** Pick & Place, Flying Saw (Uçan Testere), Rotary Knife (Döner Bıçak), Döner Tabla İndeksleme (ModSin).
- **Tek Tıkla TwinCAT 3 Export:**
  - `GVL_CamTables.TcGVL` + `FB_LoadCamTables.TcPOU` (doğrudan TwinCAT projesine import edilebilir XML ZIP veya kopyalanabilir ST kodu — hem `MC_TABLETYPE_MOTIONFUNCTION` hem `MC_TABLETYPE_EQUIDISTANT` modunda).
  - CSV dışa aktarma (örneklenmiş eğri veya ham noktalar) ve `.cambench.json` proje kaydetme/açma.

## Nasıl Kullanılır?
- **Tarayıcıdan direkt aç (kurulumsuz):** https://batr-izmir.github.io/cam-bench/
- **Masaüstü tek dosya `.exe`:** [Releases](../../releases) kısmından `CamBench.exe` indirip çift tıklayın (Windows 10/11 64-bit, kurulum gerekmez).
- **Kaynak koddan:**
  ```powershell
  python start_cambench.py
  ```
  *(Hiçbir harici Python paketi gerektirmez — %100 Python standart kütüphanesi ile çalışır.)*
