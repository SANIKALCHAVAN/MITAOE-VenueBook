import { trainModels } from "../server/ml.js";

try {
  const summary = trainModels();
  console.log("Trained MITAOE ML models:", JSON.stringify(summary));
} catch (error) {
  console.error(`Model training failed: ${error.message}`);
  process.exitCode = 1;
}
