import { useAuthStore } from "@/stores/auth";
import { useLayoutStore } from "@/stores/layout";
import { baseURL } from "@/utils/constants";
import { upload as postTus, UploadError, useTus } from "./tus";
import { createURL, fetchURL, removePrefix, StatusError } from "./utils";
import { isEncodableResponse, makeRawResource } from "@/utils/encodings";
import { logout } from "@/utils/auth";

export async function fetch(url: string, signal?: AbortSignal) {
  // The raw content (of a CSV file) only for a user who may download it:
  // to anyone else the server answers that with 202 and no file at all.
  // They get the file's JSON, without its content, as for any text file.
  const encoding =
    isEncodableResponse(url) && useAuthStore().user?.perm.download === true;
  url = removePrefix(url);
  const res = await fetchURL(`/api/resources${url}`, {
    signal,
    headers: {
      "X-Encoding": encoding ? "true" : "false",
    },
  });

  let data: Resource;
  try {
    if (res.headers.get("Content-Type") == "application/octet-stream") {
      data = await makeRawResource(res, url);
    } else {
      data = (await res.json()) as Resource;
    }
  } catch (e) {
    // Check if the error is an intentional cancellation
    if (e instanceof Error && e.name === "AbortError") {
      throw new StatusError("000 No connection", 0, true);
    }
    throw e;
  }
  data.url = `/files${url}`;

  if (data.isDir) {
    if (!data.url.endsWith("/")) data.url += "/";
    // Perhaps change the any
    data.items = data.items.map((item: any, index: any) => {
      item.index = index;
      item.url = `${data.url}${encodeURIComponent(item.name)}`;

      if (item.isDir) {
        item.url += "/";
      }

      return item;
    });
  }

  return data;
}

export async function fetchAll(url: string): Promise<RecursiveEntry[]> {
  url = removePrefix(url);
  const res = await fetchURL(`/api/resources/recursive${url}`, {});
  return (await res.json()) as RecursiveEntry[];
}

async function resourceAction(url: string, method: ApiMethod, content?: any) {
  url = removePrefix(url);

  const opts: ApiOpts = {
    method,
  };

  // "" too: a PUT of an emptied file sends its (empty) text
  if (content !== undefined) {
    opts.body = content;
  }

  const res = await fetchURL(`/api/resources${url}`, opts);

  return res;
}

export async function remove(url: string) {
  return resourceAction(url, "DELETE");
}

export async function put(url: string, content: string) {
  return resourceAction(url, "PUT", content);
}

export function download(format: any, ...files: string[]) {
  let url = `${baseURL}/api/raw`;

  if (files.length === 1) {
    url += removePrefix(files[0]) + "?";
  } else {
    let arg = "";

    for (const file of files) {
      arg += removePrefix(file) + ",";
    }

    arg = arg.substring(0, arg.length - 1);
    arg = encodeURIComponent(arg);
    url += `/?files=${arg}&`;
  }

  if (format) {
    url += `algo=${format}&`;
  }

  window.open(url);
}

export async function post(
  url: string,
  content: ApiContent = "",
  overwrite = false,
  onupload: any = () => {}
) {
  const generation = uploadGeneration;
  // Use the pre-existing API if:
  const useResourcesApi =
    // a folder is being created
    url.endsWith("/") ||
    // We're not using http(s)
    (content instanceof Blob &&
      !["http:", "https:"].includes(window.location.protocol)) ||
    // Tus is disabled / not applicable
    !(await useTus(content));
  checkNotAborted(generation);
  return useResourcesApi
    ? postResources(url, content, overwrite, onupload, generation)
    : postTus(url, content, overwrite, onupload);
}

// Uploads sent as a plain POST (when tus is not used), so they can be
// aborted along with the tus ones.
const RESOURCE_UPLOADS = new Set<XMLHttpRequest>();

// Bumped by every abort. post() awaits before the upload exists (and can
// be aborted), so it checks after each await that no abort happened since
// it was called; otherwise an upload aborted in that window, e.g. by
// logout, would still start.
let uploadGeneration = 0;

function checkNotAborted(generation: number) {
  // same message as an aborted tus upload, which the upload store skips
  if (generation !== uploadGeneration) throw new Error("Upload aborted");
}

// Aborts the plain POST uploads, and every upload that post() has not
// handed to its transport yet. The upload store's abort() calls this along
// with tus' abortAllUploads().
export function abortResourceUploads() {
  uploadGeneration++;
  for (const request of [...RESOURCE_UPLOADS]) {
    request.abort();
  }
  RESOURCE_UPLOADS.clear();
}

async function postResources(
  url: string,
  content: ApiContent = "",
  overwrite = false,
  onupload: any,
  generation: number
) {
  url = removePrefix(url);

  let bufferContent: ArrayBuffer;
  if (
    content instanceof Blob &&
    !["http:", "https:"].includes(window.location.protocol)
  ) {
    bufferContent = await new Response(content).arrayBuffer();
    checkNotAborted(generation);
  }

  const authStore = useAuthStore();
  // the token this request is sent with (see fetchURL)
  const sentJwt = authStore.jwt;
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(
      "POST",
      `${baseURL}/api/resources${url}?override=${overwrite}`,
      true
    );
    request.setRequestHeader("X-Auth", sentJwt);

    if (typeof onupload === "function") {
      request.upload.onprogress = onupload;
    }

    request.onload = () => {
      if (request.status === 200) {
        resolve(request.responseText);
      } else {
        // The session is over (e.g. revoked elsewhere): back to the login
        // page, as for other API calls and tus. That aborts the uploads,
        // and the upload store shows no error for them. Not for a token
        // replaced since the request went out.
        if (request.status === 401 && sentJwt && authStore.jwt === sentJwt) {
          logout(undefined, sentJwt);
        }
        // with the status, like a failed tus upload: a 409 (the file
        // exists) lets the upload store offer to replace it
        reject(
          new UploadError(
            request.responseText || `${request.status}`,
            request.status,
            "POST"
          )
        );
      }
    };

    request.onerror = () => {
      reject(new Error("001 Connection aborted"));
    };

    // same message as an aborted tus upload, which the upload store skips
    request.onabort = () => {
      reject(new Error("Upload aborted"));
    };

    request.onloadend = () => {
      RESOURCE_UPLOADS.delete(request);
    };

    RESOURCE_UPLOADS.add(request);
    request.send(bufferContent || content);
  });
}

function moveCopy(
  items: any[],
  copy = false,
  overwrite = false,
  rename = false
) {
  const layoutStore = useLayoutStore();
  const promises = [];

  for (const item of items) {
    const from = item.from;
    const to = encodeURIComponent(removePrefix(item.to ?? ""));
    const finalOverwrite =
      item.overwrite == undefined ? overwrite : item.overwrite;
    const finalRename = item.rename == undefined ? rename : item.rename;
    const url = `${from}?action=${
      copy ? "copy" : "rename"
    }&destination=${to}&override=${finalOverwrite}&rename=${finalRename}`;
    promises.push(resourceAction(url, "PATCH"));
  }
  // Close the dialog that asked for this, but never an upload's
  // Replace/Skip question shown on top of it meanwhile (callers wait for
  // the destination's listing first): closing it unanswered skips every
  // file still to be asked about.
  if (layoutStore.currentPromptName !== "replace") layoutStore.closeHovers();
  return Promise.all(promises);
}

export function move(items: any[], overwrite = false, rename = false) {
  return moveCopy(items, false, overwrite, rename);
}

export function copy(items: any[], overwrite = false, rename = false) {
  return moveCopy(items, true, overwrite, rename);
}

export async function checksum(url: string, algo: ChecksumAlg) {
  const data = await resourceAction(`${url}?checksum=${algo}`, "GET");
  return (await data.json()).checksums[algo];
}

export function getDownloadURL(file: ResourceItem, inline: any) {
  const params = {
    ...(inline && { inline: "true" }),
  };

  return createURL("api/raw" + file.path, params);
}

export function getPreviewURL(file: ResourceItem, size: string) {
  const params = {
    inline: "true",
    key: Date.parse(file.modified),
  };

  return createURL("api/preview/" + size + file.path, params);
}

export function getSubtitlesURL(file: ResourceItem) {
  const params = {
    inline: "true",
  };

  return file.subtitles?.map((d) => createURL("api/subtitle" + d, params));
}

export async function usage(url: string, signal: AbortSignal) {
  url = removePrefix(url);

  const res = await fetchURL(`/api/usage${url}`, { signal });

  try {
    return await res.json();
  } catch (e) {
    // Check if the error is an intentional cancellation
    if (e instanceof Error && e.name == "AbortError") {
      throw new StatusError("000 No connection", 0, true);
    }
    throw e;
  }
}
