# CamBench

Beckhoff TwinCAT 3 (`Tc2_MC2_Camming`) için **ücretsiz, kurulumsuz** elektronik cam (Cam Table) tasarım, analiz ve canlı eşitleme aracı — paralı TE1510 CAM Design Tool'a ihtiyaç duymadan **sınırsız sayıda** cam tablosu oluşturun, analiz edin ve doğrudan PLC'ye aktarın.

- **Tarayıcıdan hemen aç (kurulumsuz):** https://batr-izmir.github.io/cam-bench/
- **Masaüstü tek dosya `.exe` (Windows 10/11 x64):** [Releases](https://github.com/BATR-IZMIR/cam-bench/releases) sayfasından `CamBench.exe` indirip çift tıklayın.

---

## Öne Çıkan Özellikler

- **Sınırsız Cam Tablosu & Overlay Karşılaştırma:** Tek projede 1..255 arası istediğiniz kadar `CamTableID` oluşturun; yanındaki göz ikonuyla birden fazla slave eğrisini üst üste bindirip hizalayın.
- **12 TwinCAT 3 / VDI 2143 Hareket Kanunu (1:1 Uyumlu):** `POLYNOM1`, `POLYNOM3`, `POLYNOM3_VV`, `POLYNOM5`, `POLYNOM5_MM` *(TwinCAT Automatic)*, `POLYNOM7_MM` *(Jerk kontrollü)*, `SINUSLINIE`, `MODSINUSLINIE`, `BESTEHORN`, `BESCHLTRAPEZ`, `SPLINE_NATURAL`, `SPLINE_PERIODIC`.
- **Tam Dinamik Kontrol & 4 Senkronize Grafik (60 FPS):** Her nokta için `MasterPos`, `SlavePos`, `SlaveVelo (Y')`, `SlaveAcc (Y'')`, `SlaveJerk (Y''')` girişi; canlı Pozisyon ($s$), Hız ($v$), İvme ($a$) ve Jerk ($j$) grafikleri; grafik üzerinden nokta sürükle-bırak ve çift tıkla nokta ekleme.
- **Fiziksel Limit & C0/C1/C2 Süreklilik Denetimi:** Master hızını ($v_m$) ve motor limitlerini (`Vlim`, `Alim`, `Jlim`) girin; limit aşımları ve hız/ivme sıçramaları anında işaretlenir.
- **Hazır Endüstriyel Şablonlar:** Pick & Place (Dwell-Move-Dwell), Flying Saw (Uçan Testere), Rotary Knife (Döner Bıçak), Döner Tabla İndeksleme (ModSin).

---

## Canlı CSV Klasör Eşitleme (`C:\CamTables` ↔ TwinCAT 3)

Her cam değişikliğinde yeni dosya indirip PLC'ye import etme derdini ortadan kaldırır:

### 1. Tek Seferlik Kurulum
1. CamBench üst barındaki **`CSV Eşitle`** *(veya yanındaki `⚙` ayarlar)* butonuna tıklayın.
2. Eşitleme modunu seçin:
   - **`MotionFunction (Analitik)`** *(`TableType = 22`)* — Her noktanın hareket kanunu + `SlaveVelo / SlaveAcc / SlaveJerk` değerleriyle.
   - **`Equidistant (Nokta Tablosu)`** *(`TableType = 10`)* — Seçilen çözünürlükte (`16..2048`, varsayılan `360` nokta) `MasterPos;SlavePos` tablosu.
3. **Klasöre Eşitle** deyin (`CamBench.exe` otomatik olarak `C:\CamTables` oluşturup `manifest.csv` + `cam_id_*.csv` yazar; web sürümünde Edge/Chrome üzerinden `C:\CamTables` klasörünü 1 kere bağlamanız yeterlidir).
4. Aynı pencereden **`FB_SyncCamTablesFromCsv.TcPOU`** dosyasını indirip TwinCAT PLC projenize (`POUs → Add → Existing Item...`) **sadece 1 kere** ekleyin *(gerekli kütüphaneler: `Tc2_System` ve `Tc2_MC2_Camming`)*.
5. `MAIN` içinde çağırın:
   ```pascal
   fbCamSync(
       bExecute    := bSyncCams,
       sNetId      := '',               (* Lokal IPC: '' | Uzak IPC'den kendi PC'ni okumak için PC AMS NetId *)
       sFolderPath := 'C:\CamTables\'
   );

   IF fbCamSync.bDone THEN
       bCamsSynced  := TRUE;
       nSyncedCount := fbCamSync.nSyncedCount;
   END_IF
   ```

### 2. Günlük Kullanım (Import Yok · Download Yok)
- CamBench'i bir sonraki açışınızda `C:\CamTables` otomatik algılanır ve mevcut tablolarınız programa kayıpsız geri yüklenir.
- Tabloda değişiklik yapın veya yeni `CamTableID` ekleyin → **`CSV Eşitle`** butonuna tek tık basın *(pencere açmadan sessizce eşitler ve bildirim gösterir)*.
- TwinCAT PLC'de **`bSyncCams := TRUE`** tetikleyin → `FB_SyncCamTablesFromCsv` klasördeki `manifest.csv` ve tüm `cam_id_*.csv` dosyalarını okuyup NC belleğine yükler (`MotionFunction` ve `Equidistant` modlarını otomatik tanır).

### 3. Motor Çalışırken / Couple Durumdayken Güncelleme
- **Aynı `CamTableID`'yi güncellerken:** Master'ı durdurun (`MC_Halt`) → Slave'i çözün (`MC_CamOut`) → `bSyncCams := TRUE` ile yeni tabloyu yükleyin → tekrar `MC_CamIn` + sürün.
- **Durmadan canlı geçiş (Ping-Pong):** Örneğin `ID 1` çalışırken yeni eğriyi `ID 2` olarak eşitleyip `bSyncCams` ile arka planda yükleyin, ardından `MC_CamIn(CamTableID := 2, Options.ActivationMode := MC_CAMACTIVATION_NEXTCYCLE)` ile bir sonraki döngü başında darbesiz geçin.

---

## Klasik Statik Export Seçenekleri
- **TwinCAT 3 ST / XML (`.TcGVL` + `.TcPOU` ZIP):** `GVL_CamTables.TcGVL` + `FB_LoadCamTables.TcPOU` (hem `MC_TABLETYPE_MOTIONFUNCTION` hem `MC_TABLETYPE_EQUIDISTANT`).
- **CSV Dışa Aktarma:** Örneklenmiş eğri (`MasterPos;SlavePos;SlaveVelo;SlaveAcc;SlaveJerk`) veya ham noktalar.
- **Proje Dosyası (`.cambench.json`):** Çoklu tablo projesini kaydet / ekiple paylaş.

---

## Kaynak Koddan Çalıştırma
Hiçbir harici Python kütüphanesi gerektirmez (%100 Python standart kütüphanesi):
```powershell
python start_cambench.py
```
