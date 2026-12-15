import api from "./axios";

export const getImportHeaders = async (file, signal) => {
  const formData = new FormData();
  formData.append("file", file);

  const { data } = await api.post("/api/imports/headers", formData, {
    signal,
    headers: {
      "Content-Type": undefined,
    },
    transformRequest: (body, headers) => {
      if (headers) {
        if (typeof headers.delete === "function") {
          headers.delete("Content-Type");
          headers.delete("content-type");
        } else {
          delete headers["Content-Type"];
          delete headers["content-type"];
        }
      }
      return body;
    },
  });
  return data;
};

export const createImportSession = async (file, columnMapping, signal) => {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("columnMapping", JSON.stringify(columnMapping));

  const { data } = await api.post("/api/imports/sessions", formData, {
    signal,
    headers: {
      "Content-Type": undefined,
    },
    transformRequest: (body, headers) => {
      if (headers) {
        if (typeof headers.delete === "function") {
          headers.delete("Content-Type");
          headers.delete("content-type");
        } else {
          delete headers["Content-Type"];
          delete headers["content-type"];
        }
      }
      return body;
    },
  });
  return data;
};

export const listImportSessions = async (signal) => {
  const { data } = await api.get("/api/imports/sessions", { signal });
  return data;
};

export const getImportSession = async (id, signal) => {
  const { data } = await api.get(`/api/imports/sessions/${id}`, { signal });
  return data;
};

export const decideImportRow = async (id, rowIndex, decision, category) => {
  const { data } = await api.patch(`/api/imports/sessions/${id}/rows/${rowIndex}`, { decision, category });
  return data;
};

export const commitImportSession = async (id) => {
  const { data } = await api.post(`/api/imports/sessions/${id}/commit`);
  return data;
};
