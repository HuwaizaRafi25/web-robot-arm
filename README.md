# SevenArm Vision

![Status](https://img.shields.io/badge/status-UAS_Visi_Komputer-38bdf8)
![Platform](https://img.shields.io/badge/platform-Web_Browser-22c55e)
![AI](https://img.shields.io/badge/model-SSDLite320_MobileNetV3-eab308)
![Protocol](https://img.shields.io/badge/protocol-MQTT_WSS_%2B_WebRTC-818cf8)

**SevenArm Vision** adalah aplikasi web untuk teleoperasi robot arm 4-DOF secara real-time menggunakan deteksi gestur tangan **SSDLite320-MobileNetV3**, komunikasi MQTT, CCTV jarak jauh, inverse kinematics 2-DOF, dan digital twin 3D.

Proyek ini dikembangkan sebagai proyek UAS Mata Kuliah Visi Komputer, Kelompok 6.

## Daftar Isi

- [Fitur Utama](#fitur-utama)
- [Arsitektur Sistem](#arsitektur-sistem)
- [Alur Kerja](#alur-kerja)
- [Persyaratan](#persyaratan)
- [Menjalankan Proyek](#menjalankan-proyek)
- [Login dan Peran](#login-dan-peran)
- [Konfigurasi MQTT](#konfigurasi-mqtt)
- [Deteksi Gestur dan Kontrol AI](#deteksi-gestur-dan-kontrol-ai)
- [Inverse Kinematics](#inverse-kinematics)
- [Digital Twin 3D](#digital-twin-3d)
- [Kontrol Manual](#kontrol-manual)
- [CCTV](#cctv)
- [Log dan Export CSV](#log-dan-export-csv)
- [Struktur Direktori](#struktur-direktori)
- [Konfigurasi Lengkap](#konfigurasi-lengkap)
- [Troubleshooting](#troubleshooting)
- [Catatan Keamanan](#catatan-keamanan)

## Fitur Utama

- Deteksi real-time untuk gestur `fist`, `open`, `pinch`, dan `reset/thumb`.
- Inferensi ONNX Runtime Web dengan backend WebAssembly atau TensorFlow.js.
- Kontrol 4-DOF: base, shoulder, elbow, dan gripper.
- Inverse kinematics 2-DOF untuk mengubah target `(R, Z)` menjadi sudut shoulder dan elbow.
- Mode AI dan mode kontrol manual melalui slider.
- Live CCTV dari smartphone melalui WebRTC P2P.
- Fallback CCTV berbasis frame JPEG melalui MQTT ketika WebRTC tidak tersedia.
- 3D digital twin berbasis Three.js dan lima file STL.
- Kalibrasi posisi, rotasi, dan pivot mesh STL langsung dari antarmuka.
- Emergency stop (E-STOP), perintah Home, dan sinkronisasi ACK dari ESP32.
- Export telemetry pengujian ke file CSV untuk evaluasi UAS.
- Monitoring FPS, waktu inferensi, MQTT RTT, end-to-end latency, target IK, dan kondisi gripper.

## Arsitektur Sistem

```text
Kamera Laptop
     |
     | Frame 320 x 320
     v
SSDLite-MobileNetV3
     |
     | Gesture + Bounding Box
     v
Inverse Kinematics / Kontrol Manual
     |
     | MQTT WSS JSON
     v
EMQX Cloud -> ESP32-S3 -> Servo Robot Arm
     |
     | ACK status/sudut
     v
Dashboard Operator + 3D Digital Twin

Smartphone CCTV --WebRTC--> Laptop Operator
       |                     |
       +---- MQTT frame ----+  (fallback 6 FPS)
```

Komponen utama:

| Komponen | Teknologi |
|---|---|
| Antarmuka | HTML5, CSS3, JavaScript ES Module |
| AI | SSDLite320-MobileNetV3, ONNX Runtime Web, TensorFlow.js |
| Robot kontrol | 2-DOF planar inverse kinematics |
| Komunikasi | MQTT over WSS |
| CCTV P2P | WebRTC dan STUN Google |
| Fallback CCTV | MQTT JPEG frame |
| Digital twin | Three.js dan STLLoader |
| Server robot | ESP32-S3 |

## Alur Kerja

1. Operator membuka aplikasi melalui server lokal atau HTTPS.
2. Pengguna masuk dengan akun `operator` atau `cctv`.
3. Operator mengaktifkan kamera laptop untuk deteksi tangan.
4. Browser memproses frame dengan model ONNX/TensorFlow.js.
5. Gestur dikonversi menjadi sudut servo atau perintah khusus.
6. Sudut dikirim ke ESP32 melalui MQTT WSS.
7. ESP32 menggerakkan servo dan mengirim ACK telemetry.
8. Dashboard memperbarui indikator sudut, status robot, dan digital twin.
9. Smartphone dapat menyiarkan CCTV real-time ke dashboard operator.

## Persyaratan

### Perangkat lunak

- Browser modern:
  - Google Chrome atau Microsoft Edge versi terbaru direkomendasikan.
  - Firefox mendukung sebagian besar fitur, tetapi WebRTC dan model ONNX sebaiknya diuji pada Chrome/Edge.
- Kamera laptop dan kamera smartphone.
- Server web lokal atau hosting HTTPS.
- Broker MQTT yang mendukung MQTT over WSS.
- ESP32-S3 dengan koneksi jaringan.
- Servo dan robot arm 4-DOF.

### Perangkat keras

- Satu unit robot arm 4-DOF atau perangkat target.
- Servo pada pin berikut:
  - Pin 4: Base
  - Pin 5: Shoulder
  - Pin 6: Elbow
  - Pin 7: Gripper

## Menjalankan Proyek

Proyek menggunakan ES Module dan API kamera browser. Buka melalui server HTTP/HTTPS, jangan membuka `index.html` langsung melalui `file://`.

### Opsi 1: Python

```powershell
cd "D:\POLMAN\REPOSITORY_PUSAT_KEPUSTAKAAN_TRIN_POLMAN\06_AKADEMIK\SMT3\08_TR_Visi_Komputer\Assignments\robot-arm\final\web"
python -m http.server 5500
```

Lalu buka:

```text
http://localhost:5500
```

### Opsi 2: Node.js

```powershell
npx http-server . -p 5500
```

Lalu buka:

```text
http://localhost:5500
```

Untuk deployment publik atau penggunaan kamera dari perangkat lain, HTTPS sangat direkomendasikan karena izin kamera browser umumnya membutuhkan context aman.

## Login dan Peran

Login bersifat statis dan ditentukan di `js/config.js`.

| Peran | Username | Password | Fungsi |
|---|---|---|---|
| Operator | `operator` | `polman2026` | Kamera AI, kontrol robot, CCTV, digital twin, kalibrasi |
| CCTV | `cctv` | `polman2026` | Menjalankan kamera smartphone sebagai CCTV lab |

Akunnya tidak menggunakan database atau session server.

## Konfigurasi MQTT

Konfigurasi broker berada di `js/config.js` pada objek `APP_CONFIG.mqtt`.

```js
mqtt: {
  url: "wss://NAMA-BROKER:8084/mqtt",
  username: "USERNAME",
  password: "PASSWORD",
  topics: {
    cmd: "polman/k6/arm/cmd",
    ack: "polman/k6/arm/ack",
    status: "polman/k6/arm/status",
    cctvSignal: "polman/k6/cctv/signal",
    cctvFrame: "polman/k6/cctv/frame",
  },
  sendIntervalMs: 65,
}
```

Untuk deployment HTTPS, broker MQTT harus tersedia melalui WSS, umumnya pada port `8084`. Jangan menggunakan MQTT TCP port `1883` langsung dari browser.

### Topic MQTT

| Topic | Arah | Format/pemakaian |
|---|---|---|
| `polman/k6/arm/cmd` | Browser -> ESP32 | Sudut servo atau perintah `home`, `estop`, `resume` |
| `polman/k6/arm/ack` | ESP32 -> Browser | ACK sudut, waktu eksekusi, dan timestamp |
| `polman/k6/arm/status` | ESP32 -> Browser | Status koneksi, misalnya `online` |
| `polman/k6/cctv/signal` | Operator <-> CCTV | Penawaran/answer WebRTC dan ICE candidate |
| `polman/k6/cctv/frame` | CCTV -> Operator | Base64 JPEG untuk fallback |

Contoh payload sudut:

```json
{
  "b": 90,
  "s": 60,
  "e": 100,
  "g": 100,
  "ts": 1730000000000
}
```

Keterangan:

- `b`: base
- `s`: shoulder
- `e`: elbow
- `g`: gripper
- `ts`: timestamp dari browser dalam milidetik

Contoh ACK yang dapat diterima dashboard:

```json
{
  "b": 90,
  "s": 60,
  "e": 100,
  "g": 100,
  "ts": 1730000000000,
  "exec_us": 1200
}
```

Perintah dikirim menggunakan payload JSON:

```json
{ "cmd": "home", "ts": 1730000000000 }
```

Perintah tersedia: `home`, `estop`, dan `resume`.

## Deteksi Gestur dan Kontrol AI

Klik **Aktifkan Kamera AI** untuk meminta izin kamera. Kamera operator menggunakan mode depan dengan resolusi ideal 640 x 480.

### Pemetaan gestur

| Gestur | Label model | Perilaku |
|---|---|---|
| `Fist` | `fist` | Pause/idle; mempertahankan posisi terakhir |
| `Open Hand` | `open` | Menggerakkan base, shoulder, dan elbow berdasarkan posisi dan ukuran tangan |
| `Pinch` | `pinch` | Freeze posisi dan toggle gripper menggunakan dwell 700 ms |
| `Thumbs Up` | `reset` | Dwell 900 ms untuk mengembalikan robot ke Home |

### Pengaturan AI

- **Confidence threshold:** rentang `0.25–0.85`, default `0.50`.
- **Smoothing/EMA:** rentang `0.10–0.70`, default `0.30`.
- **Grip Mode Toggle:** pinch harus ditahan sekitar 700 ms sebelum gripper berubah. Menjaga posisi lengan tetap freeze selama pinch.
- **Grip Mode Hold:** gripper langsung menutup saat pinch dan terbuka kembali saat open hand. Mode ini tersedia untuk eksperimen FP/FN.

Post-processing model melakukan:

- Penghapusan class background.
- Filtering confidence.
- Penentuan objek terbaik.
- Non-Maximum Suppression berdasarkan IoU.
- Batas maksimum tiga deteksi.

## Inverse Kinematics

Robot menggunakan lengan planar 2-DOF:

- `L1 = 12 cm` dari shoulder ke elbow.
- `L2 = 12 cm` dari elbow ke ujung gripper fisik.
- Target input adalah jari-jari horizontal `R` dan tinggi `Z`.
- Solusi menggunakan konfigurasi elbow-up agar siku mengarah naik.

Konfigurasi ruang kerja aman:

| Parameter | Rentang |
|---|---:|
| `R` | `7.5–22.0 cm` |
| `Z` | `-8.5–16.5 cm` |
| Jarak efektif minimum | `5.5 cm` |

Batas jarak maksimum dibatasi sekitar `22.8 cm` untuk menghindari kondisi singularitas lurus pada panjang maksimal `24 cm`.

Offset mekanis yang dikonfigurasi saat ini:

- Shoulder offset: `0°`
- Elbow offset: `10°`
- Base dibalik secara horizontal agar gerakan tangan ke kiri layar memutar base ke kiri.

## Digital Twin 3D

Digital twin menggunakan lima mesh STL:

```text
stl/
├── base_large.stl
├── base_rotation.stl
├── lower_arm.stl
├── gripper_upper_arm.stl
└── gripper.stl
```

Jika file STL gagal dimuat, aplikasi menyediakan fallback geometri Three.js agar tampilan tetap berjalan.

Kalibrasi dilakukan melalui tombol **Kalibrasi STL**:

1. Pilih mesh atau pivot pada dropdown.
2. Sesuaikan nilai posisi `X`, `Y`, `Z`.
3. Sesuaikan nilai rotasi `X°`, `Y°`, `Z°`.
4. Gunakan sumbu RGB untuk memvisualisasikan orientasi part.
5. Klik **Copy JSON**.
6. Tempelkan output ke objek `twin3d.parts` di `js/config.js`.

## Kontrol Manual

Mode manual menyediakan kontrol langsung untuk:

| Servo | Rentang |
|---|---:|
| Base | `0–180°` |
| Shoulder | `0–90°` |
| Elbow | `20–180°` |
| Gripper | `0–100°` |

Preset tersedia:

- `Home`
- `Jangkau Depan`
- `Turun Ambil`
- `Buka/Tutup Capit`

Nilai default gripper `100°` berarti terbuka dan `10°` berarti tertutup. Sudut tutup disimpan di `10°` untuk mengurangi risiko servo stall atau panas berlebih pada SG90.

## CCTV

### Peran Smartphone

1. Login menggunakan akun `cctv`.
2. Pilih/izinkan kamera.
3. Tekan **Mulai Standby CCTV**.
4. Gunakan **Ganti Kamera** untuk berpindah antara kamera depan dan belakang.
5. Berikan layar tetap menyala; aplikasi mencoba menggunakan Screen Wake Lock.

### WebRTC

- Koneksi utama menggunakan WebRTC P2P.
- Komunikasi signaling memakai MQTT.
- STUN server Google digunakan untuk mencari jalur peer.
- CCTV aktif ditandai dengan pesan `Live WebRTC P2P`.

### Fallback MQTT

Jika WebRTC gagal atau diblokir firewall kampus:

1. Tekan **Fallback MQTT: ON** pada peran CCTV.
2. Browser mengambil frame dan mengirimkan JPEG berukuran 320 x 240 sekitar 6 FPS.
3. Dashboard menampilkan gambar melalui MQTT dan label `Live Fallback MQTT`.

Fallback dimaksudkan sebagai jalur cadangan dan bukan pengganti streaming real-time berprioritas rendah latensi.

## Log dan Export CSV

Mode AI dapat menyimpan maksimal 5000 baris telemetry pada memori browser.

Data yang diekspor meliputi:

- Waktu
- Gesture
- Confidence
- Waktu inferensi
- MQTT RTT
- Estimasi end-to-end latency
- Sudut base
- Sudut shoulder
- Sudut elbow
- Sudut grip
- Mode gripper

Tekan **Export CSV** pada strip metrik untuk mengunduh file:

```text
UAS_Telemetry_SSDLite_Arm_<timestamp>.csv
```

## Struktur Direktori

```text
.
├── index.html                 # Struktur UI dan load library CDN
├── styles.css                 # Styling dashboard
├── README.md
├── js/
│   ├── app.js                 # State aplikasi, UI, loop AI, export CSV
│   ├── ai-engine.js           # Load dan inferensi model AI
│   ├── config.js              # Login, MQTT, arm, workspace, digital twin
│   ├── kinematics.js          # Inverse kinematics dan gesture state
│   ├── mqtt-cctv.js           # MQTT, WebRTC, fallback CCTV
│   └── twin3d.js              # Scene Three.js dan digital twin STL
├── models/
│   ├── ssdlite_mobilenetv3_hand.onnx
│   ├── model_meta.json
│   └── UAS_SSDLite_MobileNetV3_Bundle*.zip
└── stl/
    ├── base_large.stl
    ├── base_rotation.stl
    ├── gripper.stl
    ├── gripper_upper_arm.stl
    └── lower_arm.stl
```

## Konfigurasi Lengkap

Seluruh konfigurasi utama dapat disesuaikan melalui `js/config.js`:

- Akun login.
- Broker dan credential MQTT.
- Topic MQTT.
- Interval pengiriman.
- Panjang lengan `L1` dan `L2`.
- Batas sudut servo.
- Sudut Home.
- Sudut buka/tutup gripper.
- Offset shoulder dan elbow.
- Ruang kerja aman.
- Ukuran bounding box untuk pemetaan jarak.
- Dwell pinch dan reset.
- Posisi, rotasi, dan skala digital twin.

Setelah mengubah broker MQTT, topik, atau alamat model, pastikan ketiga komponen berikut memakai konfigurasi yang sama:

1. Browser/dashboard.
2. ESP32-S3.
3. Smartphone CCTV.

## Troubleshooting

### Kamera tidak dapat dibuka

- Berikan izin kamera pada browser.
- Gunakan Chrome atau Edge.
- Jalankan aplikasi melalui `localhost` atau HTTPS.
- Tutup aplikasi lain yang sedang memakai kamera.
- Pastikan perangkat memiliki lebih dari satu kamera dan coba ganti kamera pada CCTV.

### Model AI tidak dimuat

- Pastikan `models/ssdlite_mobilenetv3_hand.onnx` tersedia.
- Periksa `models/model_meta.json`.
- Pastikan server web tidak mengembalikan file model sebagai `404`.
- Buka Developer Tools dan periksa tab Console serta Network.
- Pastikan koneksi internet tersedia untuk memuat library CDN pertama kali.

### MQTT selalu offline

- Periksa URL broker dan ubah menjadi `wss://`.
- Pastikan port WSS broker aktif, umumnya `8084`.
- Gunakan username dan password MQTT yang benar.
- Periksa ACL/user permission pada broker.
- Pastikan broker mendukung MQTT protocol version 4.

### ESP32 tidak menerima perintah

- Pastikan topic pada `cmd` sama persis dengan subscriber ESP32.
- Cek payload ACK pada topic `ack`.
- Pastikan ESP32 memiliki status MQTT `online`.
- Periksa apakah mode E-STOP masih aktif.
- Jika telemetri terlambat, naikkan `sendIntervalMs` atau kurangi frekuensi pengiriman.

### WebRTC CCTV tidak tersambung

- Tekan **Sambung CCTV** pada dashboard.
- Aktifkan fallback MQTT.
- Pastikan CCTV sudah menekan **Mulai Standby CCTV**.
- Periksa firewall atau jaringan yang memblokir STUN/UDP.
- Gunakan smartphone dan laptop pada jaringan yang stabil.

### Servo bergetar atau robot menabrak batas

- Aktifkan E-STOP.
- Periksa suplai daya servo.
- Periksa limit sudut dan offset mekanis.
- Sesuaikan panjang `L1`, `L2`, dan ruang kerja pada `js/config.js`.
- Pastikan gripper tidak tertutup terlalu keras.

### Digital twin tidak sinkron

- Periksa file STL pada folder `stl`.
- Jalankan kalibrasi pivot STL.
- Pastikan ACK ESP32 berisi sudut `b`, `s`, `e`, dan `g`.
- Sinkronisasi ditahan saat kalibrasi aktif agar mesh tidak bergeser.

## Catatan Keamanan

- Kredensial MQTT dan akun login saat ini ditulis langsung pada client-side code untuk kebutuhan demonstrasi UAS.
- Jangan menggunakan akun atau password ini pada sistem produksi.
- Jangan meneruskan credential MQTT ke repository publik.
- Untuk deployment nyata, gunakan ACL broker, credential terbatas, autentikasi server, serta mekanisme role yang aman.
- Gunakan suplai daya terpisah untuk servo dan tambahkan limit mekanis, relay, atau emergency stop fisik.
