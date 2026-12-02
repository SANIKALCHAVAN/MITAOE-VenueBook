import { trainModels } from "../server/ml.js";

try {
  const summary = trainModels({ allowMissingApprovalHistory: true });
  console.log("Prepared Render ML models:", JSON.stringify(summary));
} catch (error) {
  console.error(`Render model preparation failed: ${error.message}`);
  process.exitCode = 1;
}
