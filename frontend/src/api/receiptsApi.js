import api from "./axios";

// Omit the linked filter to include both states.
export const listReceipts = async ({ reviewStatus, linked } = {}, signal) => {
  const { data } = await api.get("/api/receipts", {
    params: {
      ...(reviewStatus ? { reviewStatus } : {}),
      ...(typeof linked === "boolean" ? { linked } : {}),
    },
    signal,
  });
  return data;
};

export const getReceipt = async (id, signal) => {
  const { data } = await api.get(`/api/receipts/${id}`, { signal });
  return data;
};

export const linkReceipt = async (id, expenseId) => {
  const { data } = await api.post(`/api/receipts/${id}/link`, { expenseId }, { timeout: 15000 });
  return data;
};

export const unlinkReceipt = async (id) => {
  const { data } = await api.post(`/api/receipts/${id}/unlink`);
  return data;
};

export const markReceiptReviewed = async (id, corrections) => {
  const { data } = await api.post(
    `/api/receipts/${id}/reviewed`,
    corrections && Object.keys(corrections).length > 0 ? { corrections } : {}
  );
  return data;
};

export const deleteReceipt = async (id) => {
  const { data } = await api.delete(`/api/receipts/${id}`);
  return data;
};

// Fetch through the authenticated client before displaying the image.
export const getReceiptImageBlob = async (imageUrl, signal) => {
  const response = await api.get(imageUrl, { responseType: "blob", signal });
  return response.data;
};

export const getReceiptDuplicates = async (id, signal) => {
  const { data } = await api.get(`/api/receipts/${id}/duplicates`, { signal });
  return data;
};

export const recordDuplicateDecision = async (id, { decision, duplicateOfReceiptId } = {}) => {
  const { data } = await api.post(`/api/receipts/${id}/duplicate-decision`, {
    decision,
    ...(duplicateOfReceiptId ? { duplicateOfReceiptId } : {}),
  });
  return data;
};
