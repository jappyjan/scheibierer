"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Box as PreviewIcon,
  LogOut,
  Printer as PrinterIcon,
  Send,
  Settings as SettingsIcon,
  Upload as UploadIcon,
} from "lucide-react";
import { FileUpload, type SelectedModel } from "@/components/FileUpload";
import { PrintSettings } from "@/components/PrintSettings";
import { ProgressIndicator } from "@/components/ProgressIndicator";
import { SuccessModal } from "@/components/SuccessModal";
import { CollapsiblePanel } from "@/components/CollapsiblePanel";
import { discardSlicedJob, printSlicedJob, sliceFiles } from "@/lib/api-client";
import { ErrorDisplay } from "./ErrorDisplay";
import { PrinterSelector } from "./PrinterSelector";
import type {
  PrinterWithModelDefinition,
  SliceJobSummary,
} from "@/types/printer";

// three.js is only loaded once a preview is shown.
const ToolpathPreview = dynamic(() => import("./ToolpathPreview"), {
  ssr: false,
  loading: () => (
    <ProgressIndicator infinite label="Lade 3D-Ansicht | Loading 3D view…" />
  ),
});

type StepName =
  | "choose_file"
  | "choose_printer"
  | "settings"
  | "slicing"
  | "preview"
  | "uploading"
  | "success";

const ONE_MB = 1000000;
const HUGE_FILE_SIZE = 30 * ONE_MB;
const MAX_QUANTITY = 50;

export function PrintWorkflow({
  showLogout = false,
}: {
  showLogout?: boolean;
}) {
  const [models, setModels] = useState<SelectedModel[]>([]);
  const [nozzleSize, setNozzleSize] = useState<number | null>(null);
  const [processConfigFile, setProcessConfigFile] = useState<string | null>(
    null,
  );
  const [filamentConfigFile, setFilamentConfigFile] = useState<string | null>(
    null,
  );
  const [buildPlateType, setBuildPlateType] = useState<string | null>(null);
  const [needsSupports, setNeedsSupports] = useState(false);
  const [autoOrient, setAutoOrient] = useState(true);
  const [slicingProgress, setSlicingProgress] = useState(0);
  const [activeStep, setActiveStep] = useState<StepName>("choose_file");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<"slice" | "print" | null>(
    null,
  );
  const [isHugeFile, setIsHugeFile] = useState(false);
  const [selectedPrinter, setSelectedPrinter] =
    useState<PrinterWithModelDefinition | null>(null);
  const [job, setJob] = useState<SliceJobSummary | null>(null);
  const [uploadedFileNames, setUploadedFileNames] = useState<string[] | null>(
    null,
  );
  const jobRef = useRef<SliceJobSummary | null>(null);

  const isBusy = activeStep === "slicing" || activeStep === "uploading";
  const totalObjects = models.reduce((sum, model) => sum + model.quantity, 0);

  const discardJob = useCallback(() => {
    const current = jobRef.current;
    jobRef.current = null;
    setJob(null);
    if (current) discardSlicedJob(current.jobId).catch(() => undefined);
  }, []);

  // Clean up the sliced job on the server when leaving the page.
  useEffect(() => {
    const onPageHide = () => {
      if (jobRef.current)
        discardSlicedJob(jobRef.current.jobId).catch(() => undefined);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  const handleModelsChange = useCallback(
    (next: SelectedModel[]) => {
      setModels(next);
      discardJob();
    },
    [discardJob],
  );

  const handlePrinterSelect = useCallback(
    (printer: PrinterWithModelDefinition) => {
      setSelectedPrinter(printer);
      setNozzleSize((current) =>
        current !== null && printer.availableNozzleSizes.includes(current)
          ? current
          : (printer.availableNozzleSizes[0] ?? null),
      );
      setBuildPlateType(printer.defaultBuildPlate ?? null);
      setProcessConfigFile(null);
      setFilamentConfigFile(null);
      discardJob();
      setActiveStep("settings");
    },
    [discardJob],
  );

  const handleNozzleSizeChange = useCallback((size: number | null) => {
    setNozzleSize(size);
    setProcessConfigFile(null);
    setFilamentConfigFile(null);
  }, []);

  const withSettingsChange =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      discardJob();
    };

  const startSlicing = useCallback(async () => {
    if (
      !selectedPrinter ||
      !nozzleSize ||
      !processConfigFile ||
      !filamentConfigFile
    ) {
      return;
    }
    discardJob();
    setActiveStep("slicing");
    setErrorMessage(null);
    setRetryAction(null);
    setSlicingProgress(1);
    setIsHugeFile(models.some((model) => model.file.size > HUGE_FILE_SIZE));

    let fakeProgressTimer: ReturnType<typeof setTimeout> | null = null;
    const MAX_PROGRESS = 95;
    const increaseProgress = () => {
      fakeProgressTimer = setTimeout(() => {
        setSlicingProgress((current) =>
          Math.min(
            MAX_PROGRESS,
            current + Math.random() * (MAX_PROGRESS - current) * 0.1,
          ),
        );
        increaseProgress();
      }, Math.random() * 1000);
    };
    increaseProgress();

    try {
      const formData = new FormData();
      for (const model of models) {
        formData.append("files", model.file);
        formData.append("quantities", String(model.quantity));
      }
      formData.set("printer_manufacturer", selectedPrinter.manufacturer);
      formData.set("printer_model", selectedPrinter.model);
      formData.set("printer_name", selectedPrinter.name);
      formData.set("settings_nozzleSize", nozzleSize.toString());
      formData.set("settings_processConfigFile", processConfigFile);
      formData.set("settings_filamentConfigFile", filamentConfigFile);
      formData.set("settings_needsSupports", needsSupports.toString());
      if (buildPlateType)
        formData.set("settings_buildPlateType", buildPlateType);
      formData.set("settings_autoOrient", autoOrient.toString());

      const response = await sliceFiles(formData);
      if (response.status !== "success") {
        setErrorMessage(response.error);
        setRetryAction("slice");
        setActiveStep("settings");
        return;
      }
      jobRef.current = response.data;
      setJob(response.data);
      setSlicingProgress(100);
      setActiveStep("preview");
    } catch (error) {
      setErrorMessage(
        (error as Error).message ||
          "Verbindung fehlgeschlagen | Connection failed",
      );
      setRetryAction("slice");
      setActiveStep("settings");
    } finally {
      if (fakeProgressTimer) clearTimeout(fakeProgressTimer);
      setSlicingProgress(0);
    }
  }, [
    models,
    selectedPrinter,
    nozzleSize,
    processConfigFile,
    filamentConfigFile,
    needsSupports,
    buildPlateType,
    autoOrient,
    discardJob,
  ]);

  const sendToPrinter = useCallback(async () => {
    const current = jobRef.current;
    if (!current) return;
    setActiveStep("uploading");
    setErrorMessage(null);
    setRetryAction(null);
    try {
      const response = await printSlicedJob(current.jobId);
      if (response.status !== "success") {
        setErrorMessage(response.error);
        setRetryAction("print");
        setActiveStep("preview");
        return;
      }
      jobRef.current = null;
      setUploadedFileNames(response.data.fileNames);
      setActiveStep("success");
    } catch (error) {
      setErrorMessage((error as Error).message);
      setRetryAction("print");
      setActiveStep("preview");
    }
  }, []);

  const resetWorkflow = useCallback(() => {
    discardJob();
    setActiveStep("choose_file");
    setSlicingProgress(0);
    setSelectedPrinter(null);
    setNozzleSize(null);
    setProcessConfigFile(null);
    setFilamentConfigFile(null);
    setBuildPlateType(null);
    setNeedsSupports(false);
    setAutoOrient(true);
    setIsHugeFile(false);
    setModels([]);
    setErrorMessage(null);
    setRetryAction(null);
    setUploadedFileNames(null);
  }, [discardJob]);

  const filesTitle =
    models.length === 0
      ? "Modelle hochladen | Upload models"
      : models.length === 1
        ? `${models[0].file.name}${models[0].quantity > 1 ? ` ×${models[0].quantity}` : ""}`
        : `${models.length} Dateien, ${totalObjects} Objekte | ${models.length} files, ${totalObjects} objects`;

  const canSlice =
    !!nozzleSize &&
    !!processConfigFile &&
    !!filamentConfigFile &&
    !!selectedPrinter &&
    models.length > 0 &&
    totalObjects <= MAX_QUANTITY;

  return (
    <div className="flex min-h-dvh flex-col bg-gray-50">
      <main className="grow py-4 sm:py-8">
        <div className="mx-auto max-w-3xl px-3 sm:px-4">
          <div className="mb-4 flex items-center gap-3 sm:mb-8">
            <PrinterIcon className="h-7 w-7 text-blue-600 sm:h-8 sm:w-8" />
            <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">
              Scheibierer 4000
            </h1>
            {showLogout && (
              <form method="post" action="/api/auth/logout" className="ml-auto">
                <button
                  type="submit"
                  className="flex h-10 items-center gap-1.5 rounded-md px-3 text-sm text-gray-600 hover:bg-gray-100"
                >
                  <LogOut className="h-4 w-4" />
                  <span className="hidden sm:inline">Abmelden | Log out</span>
                  <span className="sr-only sm:hidden">Log out</span>
                </button>
              </form>
            )}
          </div>

          <div className="space-y-4 sm:space-y-6">
            <CollapsiblePanel
              title={filesTitle}
              icon={UploadIcon}
              isOpen={activeStep === "choose_file"}
              disabled={isBusy}
              onToggle={() => setActiveStep("choose_file")}
            >
              <FileUpload
                models={models}
                onChange={handleModelsChange}
                maxQuantity={MAX_QUANTITY}
              />
              {totalObjects > MAX_QUANTITY && (
                <p className="mt-2 text-sm text-red-600">
                  Maximal {MAX_QUANTITY} Objekte | At most {MAX_QUANTITY}{" "}
                  objects
                </p>
              )}
              <button
                type="button"
                disabled={models.length === 0 || totalObjects > MAX_QUANTITY}
                onClick={() =>
                  setActiveStep(selectedPrinter ? "settings" : "choose_printer")
                }
                className="mt-4 w-full rounded-md bg-blue-600 px-4 py-3 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Weiter | Continue
              </button>
            </CollapsiblePanel>

            {models.length > 0 && (
              <CollapsiblePanel
                title={
                  selectedPrinter
                    ? `${selectedPrinter.name} (${selectedPrinter.manufacturer} ${selectedPrinter.model})`
                    : "Drucker auswählen | Select printer"
                }
                icon={PrinterIcon}
                isOpen={activeStep === "choose_printer"}
                disabled={isBusy}
                onToggle={() => setActiveStep("choose_printer")}
              >
                <PrinterSelector
                  selectedPrinter={selectedPrinter}
                  onPrinterSelect={handlePrinterSelect}
                />
              </CollapsiblePanel>
            )}

            {selectedPrinter !== null && models.length > 0 && (
              <CollapsiblePanel
                title="Druckeinstellungen | Print settings"
                icon={SettingsIcon}
                isOpen={activeStep === "settings"}
                disabled={isBusy}
                onToggle={() => setActiveStep("settings")}
              >
                <PrintSettings
                  nozzleSize={nozzleSize}
                  processConfigFile={processConfigFile}
                  filamentConfigFile={filamentConfigFile}
                  needsSupports={needsSupports}
                  buildPlateType={buildPlateType}
                  autoOrient={autoOrient}
                  onNozzleSizeChange={withSettingsChange(
                    handleNozzleSizeChange,
                  )}
                  onProcessConfigFileChange={withSettingsChange(
                    setProcessConfigFile,
                  )}
                  onFilamentConfigFileChange={withSettingsChange(
                    setFilamentConfigFile,
                  )}
                  onNeedsSupportsChange={withSettingsChange(setNeedsSupports)}
                  onBuildPlateTypeChange={withSettingsChange(setBuildPlateType)}
                  onAutoOrientChange={withSettingsChange(setAutoOrient)}
                  selectedPrinter={selectedPrinter}
                />

                <button
                  disabled={!canSlice}
                  type="button"
                  onClick={startSlicing}
                  className="mt-6 w-full rounded-md bg-blue-600 px-4 py-3 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50"
                >
                  Slicen & Vorschau | Slice & preview
                </button>
              </CollapsiblePanel>
            )}

            {activeStep === "slicing" && (
              <div className="rounded-lg bg-white p-6 shadow-sm">
                <ProgressIndicator
                  progress={slicingProgress}
                  infinite={isHugeFile}
                  label="Slicing"
                />
              </div>
            )}

            {job &&
              (activeStep === "preview" || activeStep === "uploading") && (
                <CollapsiblePanel
                  title="Vorschau | Preview"
                  icon={PreviewIcon}
                  isOpen
                  onToggle={() => undefined}
                >
                  <ToolpathPreview
                    key={job.jobId}
                    jobId={job.jobId}
                    plates={job.plates}
                  />
                  <p className="mt-3 text-xs text-gray-500">
                    Ziehen zum Drehen, zwei Finger zum Zoomen/Verschieben. |
                    Drag to rotate, pinch / two fingers to zoom and pan.
                  </p>
                  <div className="sticky bottom-0 -mx-4 mt-4 flex gap-3 border-t border-gray-100 bg-white px-4 py-3 sm:static sm:mx-0 sm:border-0 sm:p-0">
                    <button
                      type="button"
                      disabled={activeStep === "uploading"}
                      onClick={() => {
                        discardJob();
                        setActiveStep("settings");
                      }}
                      className="flex-1 rounded-md border border-gray-300 px-4 py-3 text-gray-700 disabled:opacity-50"
                    >
                      Zurück | Back
                    </button>
                    <button
                      type="button"
                      disabled={activeStep === "uploading"}
                      onClick={sendToPrinter}
                      className="flex flex-2 items-center justify-center gap-2 rounded-md bg-green-600 px-4 py-3 font-medium text-white hover:bg-green-700 disabled:opacity-60"
                    >
                      <Send className="h-4 w-4" />
                      {activeStep === "uploading"
                        ? "Sende… | Sending…"
                        : "An Drucker senden | Send to printer"}
                    </button>
                  </div>
                </CollapsiblePanel>
              )}

            {errorMessage && (
              <ErrorDisplay
                errorMessage={errorMessage}
                onRetry={retryAction === "print" ? sendToPrinter : startSlicing}
                hasRetry={retryAction !== null}
              />
            )}
          </div>
        </div>
      </main>

      <footer className="py-8">
        <div className="mx-auto max-w-3xl px-4 text-center text-sm text-gray-600">
          <p>
            Entwickelt von | Developed by{" "}
            <a
              href="https://github.com/JappyJan"
              className="text-blue-600 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              JappyJan
            </a>
          </p>
          <p className="mt-2">
            Quellcode verfügbar auf | Source code available on{" "}
            <a
              href="https://github.com/jappyjan/fablab-slicer"
              className="text-blue-600 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
          </p>
          <p className="mt-2">
            Fehler gefunden oder Verbesserungsvorschlag? | Found a bug or have a
            feature request?{" "}
            <a
              href="https://github.com/jappyjan/fablab-slicer/issues"
              className="text-blue-600 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              Issue erstellen | Create an issue
            </a>
          </p>
        </div>
      </footer>

      <SuccessModal
        isOpen={activeStep === "success"}
        onClose={resetWorkflow}
        fileNames={uploadedFileNames ?? []}
      />
    </div>
  );
}
