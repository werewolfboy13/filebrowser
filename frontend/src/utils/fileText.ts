// Whether the server sent this file's text, so that it can be edited.
// Not for a file over the server's size limit for text (a "blob", which a
// CSV file asked for with ?edit=true can be), nor to a user who may not
// download it: the editor would show those empty, and a save would write
// that empty text over the file. The server leaves out the content of an
// empty file too (size is the target's for a symbolic link).
export const hasText = (req: Resource) =>
  (req.type === "text" || req.type === "textImmutable") &&
  (typeof req.content === "string" || req.size === 0);
