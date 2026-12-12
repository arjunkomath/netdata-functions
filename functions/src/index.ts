import * as logger from "firebase-functions/logger";
import { getAuth } from "firebase-admin/auth";
import { onRequest } from "firebase-functions/v2/https";
import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

initializeApp();

export const createToken = onRequest(
  { timeoutSeconds: 1200, region: ["us-central1"] },
  async (req, res) => {
    if (req.method != "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const userId = req.body.userId;
    logger.info("Creating token");
    const token = await getAuth().createCustomToken(userId);
    res.status(200).send({ token });
  }
);

type UserData = {
  api_key: string;
  enable_alert_notifications: boolean;
  device_tokens: string[];
};

export const customAlertNotificationWebhook = onRequest(
  { timeoutSeconds: 1200, region: ["us-central1"] },
  async (req, res) => {
    if (req.method != "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const apiKey = req.query.apiKey;
    if (!apiKey) {
      logger.error("No api key provided");
      res.status(400).send("No api key provided");
      return;
    }

    const title = req.body.title;
    const body = req.body.body;

    if (!title || !body) {
      logger.error("No title or body provided");
      res.status(400).send("No title or body provided");
      return;
    }

    const user = await getFirestore()
      .collection("users")
      .where("api_key", "==", apiKey)
      .get();

    if (user.empty) {
      logger.error("No user found for the provided api key");
      res.status(401).send("Unauthorized");
      return;
    }

    const userData: UserData = user.docs[0].data() as UserData;

    if (!userData.enable_alert_notifications) {
      logger.error("User has disabled alert notifications");
      res.status(400).send("Alert notifications disabled");
      return;
    }

    const deviceTokens = userData.device_tokens;
    if (!deviceTokens?.length) {
      logger.error("No device tokens found for user");
      res.status(400).send("No device tokens found");
      return;
    }

    // The app uses these to open the alerting server's Alarms tab. FCM data values must be strings.
    const data: Record<string, string> = {
      type: req.body.type === "test" ? "test" : "alert",
    };
    for (const key of ["agent_guid", "host_guid", "host"]) {
      const value = req.body[key];
      if (typeof value === "string" && value.length > 0) {
        data[key] = value;
      }
    }

    logger.info(`Sending notification to ${deviceTokens.length} devices`);
    for (const token of deviceTokens) {
      try {
        await getMessaging().send({
          token,
          notification: {
            title,
            body,
          },
          data,
          apns: {
            payload: {
              aps: {
                sound: "default",
              },
            },
          },
        });
      } catch (error) {
        logger.error("Error sending notification", error);
        if (
          (error as { code: string }).code ===
          "messaging/registration-token-not-registered"
        ) {
          logger.info("Removing invalid device token");
          await getFirestore()
            .collection("users")
            .doc(user.docs[0].id)
            .update({
              device_tokens: FieldValue.arrayRemove(token),
            });
        }
      }
    }

    res.status(200).send({ success: true });
  }
);
