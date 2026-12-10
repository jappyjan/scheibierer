import React from "react";
import { CircleCheck, X } from "lucide-react";

interface SuccessModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileNames: string[];
}

export function SuccessModal({
  isOpen,
  onClose,
  fileNames,
}: SuccessModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="success-title"
    >
      <div className="animate-modal-appear relative w-full max-w-sm rounded-lg bg-white p-6">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center text-gray-400 hover:text-gray-600"
          aria-label="Schließen | Close"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex flex-col items-center">
          <div className="relative mb-4">
            <div className="absolute inset-0 scale-150 animate-pulse rounded-full bg-green-100" />
            <CircleCheck className="animate-success-check relative h-12 w-12 text-green-500" />
          </div>

          <h3
            id="success-title"
            className="mb-2 text-lg font-semibold text-gray-900"
          >
            Erfolg! | Success!
          </h3>
          <p className="text-center text-gray-600">
            Deine Datei wurde verarbeitet und hochgeladen. Du kannst den Druck
            jetzt am Drucker starten.
          </p>
          <p className="mt-2 text-center text-sm text-gray-500">
            Your file has been processed and uploaded. You can now start the
            print from the printer&apos;s interface.
          </p>
          <div className="mt-4 w-full text-center text-gray-600">
            <b>Dateiname(n) auf Drucker | File name(s) on printer:</b>
            <ul className="mt-1 break-all text-sm">
              {fileNames.map((fileName) => (
                <li key={fileName}>{fileName}</li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="mt-6 w-full rounded-md bg-blue-600 px-4 py-3 text-white hover:bg-blue-700"
          >
            Neuer Druck | New print
          </button>
        </div>
      </div>
    </div>
  );
}
