// Verify a Firebase ID token with Google's Identity Toolkit REST API.
// The web API key is a public project identifier (it ships in the web
// bundle); FIREBASE_API_KEY in the environment overrides it.
const FIREBASE_API_KEY =
  process.env.FIREBASE_API_KEY || "AIzaSyC3T24xPyrHaZeKIsi6sI6jUabCJbjphjc";

const verifyFirebaseIdToken = async (idToken) => {
  if (!idToken) return null;
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const user = data.users?.[0];
    if (!user?.email) return null;
    return { email: user.email.toLowerCase(), uid: user.localId };
  } catch {
    return null;
  }
};

module.exports = { verifyFirebaseIdToken };
