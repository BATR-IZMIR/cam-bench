# CamBench

Beckhoff TwinCAT 3 (`Tc2_MC2_Camming`) hareket kontrol sistemleri için açık kaynaklı elektronik cam (Cam Table) tasarım, kinematik analiz ve çalışma zamanı (runtime) tablo eşitleme yazılımı.

- **Web Uygulaması:** https://batr-izmir.github.io/cam-bench/
- **Masaüstü Yürütülebilir Dosya (Windows 10/11 x64):** [GitHub Releases](https://github.com/BATR-IZMIR/cam-bench/releases) üzerinden `CamBench.exe` indirilebilir.

---

## Temel Özellikler

- **Çoklu Cam Tablosu Yönetimi ve Katman Karşılaştırma:** `1..255` aralığında çoklu `CamTableID` tanımlama, tablo çoğaltma, benzersiz ID doğrulaması ve eğrileri aynı eksen üzerinde karşılaştırma.
- **12 VDI 2143 / TwinCAT 3 Hareket Kanunu:** `POLYNOM1`, `POLYNOM3`, `POLYNOM3_VV`, `POLYNOM5`, `POLYNOM5_MM`, `POLYNOM7_MM`, `SINUSLINIE`, `MODSINUSLINIE`, `BESTEHORN`, `BESCHLTRAPEZ`, `SPLINE_NATURAL`, `SPLINE_PERIODIC` *(Spline eğrileri TwinCAT dışa aktarımında matematiksel kayıp olmaksızın yerel `MOTIONFUNCTYPE_POLYNOM3_VV` segmentlerine derlenir)*.
- **Senkron Kinematik Analiz ve Simülasyon (60 FPS):** Pozisyon ($s$), Hız ($v$), İvme ($a$) ve Jerk ($j$) grafikleri; senkron X-ekseni yakınlaştırma/kaydırma (`Zoom/Pan`), canlı hareket simülasyonu, uyarlanabilir nokta sürükleme (`Shift` ile hassas mod) ve 50 adımlı Geri Al / İleri Al (`Ctrl+Z` / `Ctrl+Y`) desteği.
- **Sınır Değer ve Süreklilik Denetimi:** Master eksen hızına ($v_m$) bağlı fiziksel hız/ivme/jerk limit kontrolü (`Vlim`, `Alim`, `Jlim`) ile `C0 / C1 / C2` ve periyodik geçiş süreklilik doğrulaması.
- **Endüstriyel Şablonlar:** Pick & Place (Dwell-Move-Dwell), Flying Saw (Uçan Testere), Rotary Knife (Döner Bıçak), Döner Tabla İndeksleme (ModSin).

---

## Çalışma Zamanı CSV Klasör Eşitleme (`C:\CamTables` ↔ TwinCAT 3)

PLC projesini yeniden derlemeye veya hedefe tekrar yüklemeye gerek kalmadan cam tablolarının çalışma zamanında güncellenmesini sağlar.

### 1. İlk Kurulum
1. Üst araç çubuğundaki **`CSV Eşitle`** veya yapılandırma (`⚙`) düğmesini açınız.
2. Veri formatını seçiniz:
   - **`MotionFunction (Analitik)`** *(`TableType = 22`)* — Hareket kanunu ve sınır türev parametreleriyle analitik tanım.
   - **`Equidistant (Nokta Tablosu)`** *(`TableType = 10`)* — Belirtilen çözünürlükte (`16..2048`, varsayılan `361` nokta) örneklenmiş `MasterPos;SlavePos` tablosu.
3. **Klasöre Eşitle** komutu ile hedef dizine (`C:\CamTables`) `manifest.csv` ve `cam_id_*.csv` dosyalarını oluşturunuz.
4. Yapılandırma penceresinden **`FB_SyncCamTablesFromCsv.TcPOU`** dosyasını indirip TwinCAT 3 PLC projesine (`POUs → Add → Existing Item...`) bir kez ekleyiniz *(Gerekli kütüphaneler: `Tc2_System`, `Tc2_MC2_Camming`)*.
5. `MAIN` programı içerisinde aşağıdaki çağrıyı tanımlayınız:
   ```pascal
   fbCamSync(
       bExecute    := bSyncCams,
       sNetId      := '',               (* Yerel hedef: '' | Uzak IPC: Mühendislik istasyonu AMS NetId *)
       sFolderPath := 'C:\CamTables\'
   );

   IF fbCamSync.bDone THEN
       bSyncCams    := FALSE;
       bCamsSynced  := TRUE;
       nSyncedCount := fbCamSync.nSyncedCount;
   ELSIF fbCamSync.bError THEN
       bSyncCams    := FALSE;
   END_IF
   ```

### 2. Çalışma Zamanı Güncelleme Akışı
- Uygulama başlatıldığında hedef dizin otomatik okunur ve mevcut tablolar kayıpsız olarak çalışma alanına yüklenir.
- Tablo düzenlemeleri sonrasında eşitleme durum göstergesi **turuncu** (eşitlenmemiş değişiklik) durumuna geçer; **`CSV Eşitle`** düğmesi ile değişiklikler atomik olarak diske yazılır.
- PLC tarafında **`bSyncCams := TRUE`** tetiklendiğinde tüm tablolar NC belleğine yüklenir ve işlem tamamlandığında `bSyncCams` otomatik olarak sıfırlanır.

### 3. Eksen Kuplajı Aktifken Güncelleme Yöntemleri
- **Aynı `CamTableID` Üzerinde Güncelleme:** Master eksen durdurulur (`MC_Halt`) → Slave kuplajı çözülür (`MC_CamOut`) → `bSyncCams := TRUE` ile tablo güncellenir → `MC_CamIn` ile kuplaj yeniden devreye alınır.
- **Kesintisiz Geçiş (Ping-Pong):** Aktif tablo (ör. `ID 1`) çalışmaya devam ederken yeni profil farklı bir kimlikle (ör. `ID 2`) eşitlenip yüklenir; ardından `MC_CamIn(CamTableID := 2, Options.ActivationMode := MC_CAMACTIVATION_NEXTCYCLE)` ile dönem başında darbesiz geçiş yapılır.

---

## Dışa Aktarma Formatları
- **TwinCAT 3 ST / XML (`.TcGVL` + `.TcPOU` ZIP):** `GVL_CamTables.TcGVL` ve `FB_LoadCamTables.TcPOU` (`MC_TABLETYPE_MOTIONFUNCTION` ve `MC_TABLETYPE_EQUIDISTANT`).
- **CSV:** Örneklenmiş kinematik eğri (`MasterPos;SlavePos;SlaveVelo;SlaveAcc;SlaveJerk`) veya ham hareket noktaları.
- **Proje Dosyası (`.cambench.json`):** Çoklu tablo proje yedeği.

---

## Kaynak Koddan Çalıştırma
Harici Python paketi gerektirmez (yalnızca Python 3.10+ standart kütüphanesi):
```powershell
python start_cambench.py
```
