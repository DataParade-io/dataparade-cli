/**
 * Scan output keeps where something was found (file path and line range) but never the
 * source line itself, so that the files written to disk and uploaded carry no code (DATAP-965).
 */
export function removeSourceCodeFromScanOutput<ScanOutputValue>(
  scanOutputValue: ScanOutputValue
): ScanOutputValue {
  return copyWithoutSourceCodeLines(scanOutputValue) as ScanOutputValue;
}

export function removeSourceCodeFromScanOutputJsonText(scanOutputJsonText: string): string {
  let parsedScanOutput: unknown;
  try {
    parsedScanOutput = JSON.parse(scanOutputJsonText);
  } catch {
    return scanOutputJsonText;
  }
  return JSON.stringify(removeSourceCodeFromScanOutput(parsedScanOutput), null, 2);
}

function isSourceLocationWithCodeLine(candidate: Record<string, unknown>): boolean {
  return typeof candidate.filePath === 'string' && typeof candidate.code === 'string';
}

function copyWithoutSourceCodeLines(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyWithoutSourceCodeLines);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const objectValue = value as Record<string, unknown>;
  const dropCodeField = isSourceLocationWithCodeLine(objectValue);
  const copiedObject: Record<string, unknown> = {};
  for (const [fieldName, fieldValue] of Object.entries(objectValue)) {
    if (dropCodeField && fieldName === 'code') continue;
    copiedObject[fieldName] = copyWithoutSourceCodeLines(fieldValue);
  }
  return copiedObject;
}
