# AquaGuardian (WaterWise v2) — Smart ESP32 Water Tank Monitor

An end-to-end IoT water tank monitoring, quality analysis, demand forecasting, smart pre-fill, and leak detection system built with **ESP32**, **Node.js/Express**, and **MySQL**.

---

## Key Features

### 1. Real-Time Tank & Water Quality Monitoring
- **Ultrasonic Level Sensing (`AJ-SR04M`)**: Measures water distance, depth (cm), and fill percentage with sensor-error detection.
- **Water Quality & Purity Score**: Reads **pH** (GPIO 34), **TDS** (GPIO 35), and **Turbidity** (GPIO 32) using median filtering (`getMedianNum`) and computes an overall purity donut score on the dashboard.
- **Animated Web Dashboard**: Served directly from ESP32 `PROGMEM` with live level waves, sensor bars, notifications dropdown, and **User** (`/dashboard`) + **Admin** (`/admin`) views with cookie-based authentication.

### 2. Smart Pump Automation & Safety
- **Auto & Manual Modes**: Automatically turns the pump ON at `<= 20%` and OFF at the user's configurable `desiredLevel`, or allows manual toggle from the UI.
- **Master Enable Switch**: Hardware-safe override that forces the pump OFF when disabled.
- **Stagnation Detection**: Detects when the pump is running but the tank level is not rising (`noWaterDetected`), alerting the user to an empty source or dry-run condition.

### 3. Demand Forecasting & Time-to-Empty
- **28-Day Hour-of-Week Model (`GET /api/forecast`)**: Learns hourly consumption rates (168 hour-of-week buckets with hour-of-day and global mean fallbacks) and median pump fill rate from historical readings.
- **24-Hour Simulation**: Projects both a **No Pump** curve and a **Scheduled** curve in 10-minute steps, reporting **Time to Low** (`<= 20%`), **Time to Empty**, and `emptyAt`.
- **Interactive Forecast Chart**: Displays a dual-series Chart.js forecast directly on the dashboard, refreshing every 5 minutes.

### 4. Smart Pre-Fill Scheduling
- **Peak-Demand Pre-Fill (`GET /api/schedule`)**: Identifies upcoming peak usage hours (`>= 1.5x` mean consumption) and calculates the exact pre-fill start window needed to reach `80%` beforehand.
- **Fail-Safe ESP32 Polling**: Firmware polls `/api/schedule` every 60 seconds (2 s timeout) and automatically reverts `prefillActive` to `false` if the backend is unreachable.

### 5. Leak Detection & Alerts
- **EMA Level-Trend Analysis**: Smooths `levelPercent` with an Exponential Moving Average (`LEAK_EMA_ALPHA = 0.2`) and monitors idle tank drops after a 2-minute settle period (`LEAK_SETTLE_MS`).
- **Confirmed Multi-Strike Latching**: Confirms a leak after `LEAK_CONFIRM_COUNT = 3` consecutive drops (`>= 1.0%` per 5-minute check) and calculates leak rate in `%/min`.
- **Optional Hardware Probe & Pump Lockout**: Supports an optional floor moisture probe on GPIO 33 (`USE_LEAK_PROBE`) and optional pump lockout (`LEAK_BLOCK_PUMP`).
- **Alert Banner & Event History**: Shows a dismissible red alert banner on the dashboard (`POST /resetleak`) and logs all leak events to MySQL (`POST /api/leak`, `GET /api/leaks`).

### 6. Historical Analytics & Synthetic Testing
- **Multi-Range History (`GET /api/stats`)**: View Live, Weekly, Monthly, and Yearly trends powered by MySQL.
- **14-Day Usage Seeder (`GET /api/seed-usage`)**: Generates 14 days of realistic weekday/weekend synthetic tank & pump data for instant forecasting tests.

---

## Repository Structure

```text
├── .gitignore
├── README.md
├── firmware/
│   └── aquaguardianfinal1/
│       └── aquaguardianfinal1.ino   # ESP32 firmware & PROGMEM web UI
└── backend/
    ├── package.json                 # Node.js dependencies
    └── server.js                    # Express API & MySQL integration
```

---

## Quick Start

### Backend (Node.js + MySQL)
1. Create a MySQL database named `water_monitor`.
2. Update your MySQL credentials in `backend/server.js` if needed.
3. Install dependencies and start the server:
   ```bash
   cd backend
   npm install
   npm start
   ```
4. *(Optional)* Seed 14 days of synthetic usage data to test forecasting immediately:
   ```bash
   curl http://localhost:3000/api/seed-usage
   curl http://localhost:3000/api/forecast
   ```

### Firmware (ESP32)
1. Open `firmware/aquaguardianfinal1/aquaguardianfinal1.ino` in the Arduino IDE.
2. Update `ssid`, `password`, and `BACKEND_URL` (`http://<YOUR_PC_IP>:3000`).
3. Select your ESP32 board and upload.
4. Open `http://<ESP32_IP>/` in your browser and sign in (`user` / `password`, or `admin` / `password`).
