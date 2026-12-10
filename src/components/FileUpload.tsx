"use client";

import React, { useCallback, useId, useState } from "react";
import { FileBox, Minus, Plus, Trash2, Upload } from "lucide-react";

export interface SelectedModel {
  id: string;
  file: File;
  quantity: number;
}

interface FileUploadProps {
  models: SelectedModel[];
  onChange: (models: SelectedModel[]) => void;
  maxQuantity?: number;
}

const ACCEPTED_EXTENSIONS = [".stl", ".3mf"];

function isSupported(file: File) {
  const name = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function is3mf(file: File) {
  return file.name.toLowerCase().endsWith(".3mf");
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

let nextId = 0;

export function FileUpload({
  models,
  onChange,
  maxQuantity = 50,
}: FileUploadProps) {
  const inputId = useId();
  const [isDragging, setIsDragging] = useState(false);
  const [rejected, setRejected] = useState<string[]>([]);
  const [rejected3mf, setRejected3mf] = useState<string[]>([]);

  const addFiles = useCallback(
    (fileList: FileList | null) => {
      if (!fileList) return;
      const files = Array.from(fileList);
      const notSupported = files
        .filter((file) => !isSupported(file))
        .map((file) => file.name);
      // The slicer accepts only one .3mf project per job.
      let has3mf = models.some((model) => is3mf(model.file));
      const extra3mf: string[] = [];
      const accepted = files.filter(isSupported).filter((file) => {
        if (!is3mf(file)) return true;
        if (has3mf) {
          extra3mf.push(file.name);
          return false;
        }
        has3mf = true;
        return true;
      });
      setRejected(notSupported);
      setRejected3mf(extra3mf);
      if (accepted.length === 0) return;
      onChange([
        ...models,
        ...accepted.map((file) => ({
          id: `model-${nextId++}`,
          file,
          quantity: 1,
        })),
      ]);
    },
    [models, onChange],
  );

  const setQuantity = (id: string, quantity: number) => {
    onChange(
      models.map((model) =>
        model.id === id
          ? { ...model, quantity: Math.min(maxQuantity, Math.max(1, quantity)) }
          : model,
      ),
    );
  };

  const remove = (id: string) => {
    setRejected3mf([]);
    onChange(models.filter((model) => model.id !== id));
  };

  return (
    <div className="space-y-4">
      <label
        htmlFor={inputId}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          addFiles(e.dataTransfer.files);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        className={`block cursor-pointer rounded-lg border-2 border-dashed p-6 text-center transition-colors sm:p-8 ${
          isDragging
            ? "border-blue-500 bg-blue-50"
            : "border-gray-300 hover:border-blue-500"
        }`}
      >
        <Upload className="mx-auto h-10 w-10 text-gray-400 sm:h-12 sm:w-12" />
        <p className="mt-2 text-gray-700">
          .STL / .3MF Dateien hierher ziehen oder tippen zum Auswählen
        </p>
        <p className="mt-1 text-sm text-gray-500">
          Drag & drop .STL / .3MF files here, or tap to choose. Multiple files
          are possible.
        </p>
        <input
          id={inputId}
          type="file"
          multiple
          accept=".stl,.3mf,model/stl,model/3mf"
          className="sr-only"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </label>

      {rejected.length > 0 && (
        <p className="text-sm text-red-600">
          Nicht unterstützt | Not supported: {rejected.join(", ")}
        </p>
      )}

      {rejected3mf.length > 0 && (
        <p className="text-sm text-red-600">
          Nur eine .3mf Datei pro Druck möglich | Only one .3mf file per print:{" "}
          {rejected3mf.join(", ")}
        </p>
      )}

      {models.length > 0 && (
        <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200">
          {models.map((model) => (
            <li
              key={model.id}
              className="flex flex-wrap items-center gap-3 p-3"
            >
              <FileBox className="h-5 w-5 shrink-0 text-blue-600" />
              <div className="min-w-0 flex-1">
                <p
                  className="truncate font-medium text-gray-900"
                  title={model.file.name}
                >
                  {model.file.name}
                </p>
                <p className="text-xs text-gray-500">
                  {formatSize(model.file.size)}
                </p>
              </div>
              {is3mf(model.file) ? (
                <span className="text-xs text-gray-500">
                  Projekt: Anzahl im Projekt festlegen | Project: set copies
                  inside the 3MF
                </span>
              ) : (
                <div
                  className="flex items-center gap-1"
                  aria-label="Anzahl | Quantity"
                >
                  <button
                    type="button"
                    onClick={() => setQuantity(model.id, model.quantity - 1)}
                    disabled={model.quantity <= 1}
                    className="flex h-10 w-10 items-center justify-center rounded-md border border-gray-300 text-gray-700 disabled:opacity-40"
                    aria-label="Weniger | Fewer"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={maxQuantity}
                    value={model.quantity}
                    onChange={(e) =>
                      setQuantity(model.id, Number(e.target.value) || 1)
                    }
                    className="h-10 w-14 rounded-md border border-gray-300 text-center"
                    aria-label={`Anzahl | Quantity ${model.file.name}`}
                  />
                  <button
                    type="button"
                    onClick={() => setQuantity(model.id, model.quantity + 1)}
                    disabled={model.quantity >= maxQuantity}
                    className="flex h-10 w-10 items-center justify-center rounded-md border border-gray-300 text-gray-700 disabled:opacity-40"
                    aria-label="Mehr | More"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => remove(model.id)}
                className="flex h-10 w-10 items-center justify-center rounded-md text-gray-400 hover:bg-red-50 hover:text-red-600"
                aria-label={`Entfernen | Remove ${model.file.name}`}
              >
                <Trash2 className="h-5 w-5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
