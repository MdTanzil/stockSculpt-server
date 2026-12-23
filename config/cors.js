const allowedOrigins = [
  "http://localhost:5173", // Local frontend
  "https://stocksculpt.web.app", // Production frontend (Replace this)
  "http://tauri.localhost", // Desktop POS app (Tauri on Windows)
  "https://tauri.localhost", // Desktop POS app (Tauri, https scheme)
  "tauri://localhost", // Desktop POS app (Tauri on macOS/Linux)
];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.log(`Blocked by CORS: ${origin}`); // Debugging log
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true, // Allows cookies & authentication headers
};

module.exports = { corsOptions };
