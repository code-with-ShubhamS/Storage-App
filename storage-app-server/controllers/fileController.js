import { createWriteStream } from "fs";
import { rm } from "fs/promises";
import path from "path";
import Directory from "../models/directoryModel.js";
import File from "../models/fileModel.js";
import { decreaseDirectorySize, increaseDirectorySize } from "../utils/updateDirectorySize.js";

const storagePath = path.join(import.meta.dirname, "..", "storage");


export const uploadFile = async (req, res, next) => {
  const fileSize = req.fileSize;
  const userId = req.user._id;
  const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
  const parentDirId = req.params.parentDirId || req.user.rootDirId;

  try {
    const parentDirData = await Directory.findOne({
      _id: parentDirId,
      userId: userId,
    });

    if (!parentDirData) {
      return res.status(404).json({ error: "Parent directory not found!" });
    }

    const filename = req.headers.filename || "untitled";
    const extension = path.extname(filename);

    const insertedFile = await File.insertOne({
      extension,
      name: filename,
      parentDirId: parentDirData._id,
      size: fileSize, // will update later if needed
      userId: userId,
    });

    const fileId = insertedFile.id;
    const fullFileName = `${fileId}${extension}`;
    const filePath = `${storagePath}/${fullFileName}`;

    const writeStream = createWriteStream(filePath);

    let uploadedBytes = 0;
    let aborted = false;

    req.on("data", (chunk) => {
      uploadedBytes += chunk.length;

      // ❌ Abort if over limit
      if (uploadedBytes > MAX_FILE_SIZE) {
        aborted = true;
        writeStream.destroy(); // Stop writing to disk
        req.destroy(); // Abort upload
      }
    });

    req.pipe(writeStream);

    writeStream.on("close", async () => {
      if (aborted) {
        await File.deleteOne({ _id: insertedFile.insertedId });
        return res
          .status(413)
          .json({ error: "Upload aborted: File too large." });
      }

      await increaseDirectorySize(parentDirId, fileSize);
      return res.status(201).json({ message: "File Uploaded" });
    });

    writeStream.on("error", async (err) => {
      console.error("Write error:", err);
      await File.deleteOne({ _id: insertedFile.insertedId });
      return res.status(500).json({ error: "Could not upload file" });
    });
  } catch (err) {
    console.log("object", err.errInfo.details);
    err.errInfo.details.schemaRulesNotSatisfied?.forEach((rule, index) => {
      console.error(`\nRule #${index + 1}`);
      console.error("Operator Name:", rule.operatorName);
      console.error("Reason:", JSON.stringify(rule, null, 2));
    });

    console.error(err);
    next(err);
  }
};

export const getFile = async (req, res) => {
  const { id } = req.params;
  const fileData = await File.findOne({
    _id: id,
    userId: req.user._id,
  }).lean();
  // Check if file exists
  if (!fileData) {
    return res.status(404).json({ error: "File not found!" });
  }

  // If "download" is requested, set the appropriate headers
  const filePath = `${storagePath}/${id}${fileData.extension}`;

  if (req.query.action === "download") {
    return res.download(filePath, fileData.name);
  }

  // Send file
  return res.sendFile(filePath, (err) => {
    if (!res.headersSent && err) {
      return res.status(404).json({ error: "File not found!" });
    }
  });
};

export const renameFile = async (req, res, next) => {
  const { id } = req.params;
  const file = await File.findOne({
    _id: id,
    userId: req.user._id,
  });

  // Check if file exists
  if (!file) {
    return res.status(404).json({ error: "File not found!" });
  }

  try {
    file.name = req.body.newFilename;
    await file.save();
    return res.status(200).json({ message: "Renamed" });
  } catch (err) {
    console.log(err);
    err.status = 500;
    next(err);
  }
};

export const deleteFile = async (req, res, next) => {
  const { id } = req.params;
  const file = await File.findOne({
    _id: id,
    userId: req.user._id,
  }).select("extension parentDirId size");

  console.log(file, "file to delete");
  if (!file) {
    return res.status(404).json({ error: "File not found!" });
  }

  try {
    await rm(`${storagePath}/${id}${file.extension}`);
    const result = await file.deleteOne();
    await decreaseDirectorySize(file.parentDirId, file.size);
    // console.log(result, "deleted file");

    return res.status(200).json({ message: "File Deleted Successfully" });
  } catch (err) {
    next(err);
  }
};
