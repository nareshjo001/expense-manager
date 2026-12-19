exports = async function () {
  const origin = context.values.get("ATLAS_RECURRING_ORIGIN");
  const secret = context.values.get("ATLAS_RECURRING_SECRET");
  if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(origin) ||
      !/^[a-f0-9]{64}$/.test(secret)) throw new Error("Missing or invalid recurring trigger configuration");

  const path = "/internal/atlas/recurring";
  const stamp = String(Date.now());
  const signature = utils.crypto.hmac("POST\n" + path + "\n" + stamp, secret, "sha256", "hex");
  const response = await context.http.post({
    url: origin + path,
    body: "",
    followRedirects: false,
    headers: {
      "X-Atlas-Timestamp": [stamp],
      "X-Atlas-Signature": [signature],
    },
  });
  if (Number(response.statusCode) !== 204) throw new Error("Recurring run did not complete");
};
