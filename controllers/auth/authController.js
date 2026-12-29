const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const User = require("../../model/User");
const Shop = require("../../model/Shop");
const ShopMember = require("../../model/ShopMember");
const { generateTokens } = require("../../utils/generateToken");
const { verifyFirebaseIdToken } = require("../../utils/firebaseAuth");

const loginUser = async (req, res) => {
  try {
    const { email, password, provider, idToken } = req.body;
    console.log("Login request for email:", email);

    // Optimized database query
    console.time("Database Query");
    const user = await User.findOne({ email }).select("+password"); // Include password field
    console.timeEnd("Database Query");

    if (!user) {
      return res.status(401).json({ message: "No user found" });
    }

    if (provider) {
      // Social/Firebase sign-in must prove identity with a Firebase ID
      // token; an email alone is never enough to mint a session.
      const verified = await verifyFirebaseIdToken(idToken);
      if (!verified || verified.email !== String(email || "").toLowerCase()) {
        return res
          .status(401)
          .json({ message: "Identity verification failed. Please sign in again." });
      }
    } else {
      console.time("Password Comparison");
      const isPasswordMatch = await bcrypt.compare(password, user.password);
      console.timeEnd("Password Comparison");

      if (!isPasswordMatch) {
        return res.status(401).json({ message: "Password match error" });
      }
    }

    console.time("Token Generation");
    const { accessToken, refreshToken } = generateTokens(user._id);
    console.timeEnd("Token Generation");

    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "Strict",
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    // Join any shops that invited this email before the account existed.
    try {
      const invited = await Shop.find({ "pendingStaff.email": user.email });
      for (const shop of invited) {
        const invite = shop.pendingStaff.find((i) => i.email === user.email);
        if (invite && shop.owner.toString() !== user._id.toString()) {
          await ShopMember.updateOne(
            { shop: shop._id, user: user._id },
            { $setOnInsert: { role: invite.role, invitedBy: invite.invitedBy } },
            { upsert: true }
          );
        }
        await Shop.findByIdAndUpdate(shop._id, {
          $pull: { pendingStaff: { email: user.email } },
        });
      }
    } catch (inviteError) {
      console.error("Pending invite join failed:", inviteError.message);
    }

    console.log("Login successful for user:", user._id);
    return res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      accessToken,
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

const logoutUser = (req, res) => {
  res.clearCookie("refreshToken", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Strict",
  });

  res.json({ message: "User logged out successfully" });
};

const dbTest = async (req, res) => {
  try {
    const users = await User.find({});
    res.json({ users: users.length });
  } catch (error) {
    console.error("Database test error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};
module.exports = { loginUser, logoutUser, dbTest };
