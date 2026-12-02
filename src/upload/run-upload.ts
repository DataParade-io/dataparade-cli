import {
  cliUploadAnonymousPreview,
  cliUploadPreview,
} from '../platform-api/upload-client';
import { reportCliUsageEvent } from '../platform-api/telemetry-client';
import { readOriginRemoteUrl } from '../output/git-context';
import {
  buildAnonymousCliPreviewUrl,
  buildImportPreviewUrl,
} from './build-preview-url';
import type { RunDataflowUploadInput, RunDataflowUploadResult } from './types';
import {
  removeSourceCodeFromScanOutput,
  removeSourceCodeFromScanOutputJsonText,
} from '../output/remove-source-code-from-scan-output';

export async function runDataflowUpload(
  inputThatMayContainSourceCode: RunDataflowUploadInput
): Promise<RunDataflowUploadResult> {
  const input: RunDataflowUploadInput = {
    ...inputThatMayContainSourceCode,
    dataflow: removeSourceCodeFromScanOutput(inputThatMayContainSourceCode.dataflow),
    files: inputThatMayContainSourceCode.files?.map((scanFile) => ({
      ...scanFile,
      content: removeSourceCodeFromScanOutputJsonText(scanFile.content),
    })),
  };
  const prefix = input.logPrefix ?? '[upload]';
  const command = input.command ?? 'scan';
  const sessionId = input.cliUsageSessionId?.trim();
  const apiKey = input.apiKey?.trim();

  try {
    if (apiKey) {
      const result = await cliUploadPreview({
        apiKey,
        dataflow: input.dataflow,
        projectName: input.projectName,
        scanJobId: input.scanJobId,
        cliUsageSessionId: sessionId,
        command,
        graphifyGraph: input.graphifyGraph,
        dataparadeGraph: input.dataparadeGraph,
        facts: input.facts,
        files: input.files,
        remoteUrl: input.repositoryDir
          ? readOriginRemoteUrl(input.repositoryDir)
          : null,
      });
      const previewUrl = buildImportPreviewUrl(result.draftId, sessionId, result.appUrl);
      if (!input.quiet) {
         
        console.log(`${prefix} Preview ready: ${previewUrl}`);
      }
      if (sessionId) {
        await reportCliUsageEvent({
          sessionId,
          event: 'upload_succeeded',
          command,
          hasApiKey: true,
          apiKey,
          draftId: result.draftId,
        });
      }
      return { draftId: result.draftId, previewUrl };
    }

    const result = await cliUploadAnonymousPreview({
      dataflow: input.dataflow,
      projectName: input.projectName,
      scanJobId: input.scanJobId,
      cliUsageSessionId: sessionId,
      command,
      graphifyGraph: input.graphifyGraph,
      dataparadeGraph: input.dataparadeGraph,
      facts: input.facts,
      files: input.files,
    });
    const previewUrl = buildAnonymousCliPreviewUrl(
      result.claimToken,
      sessionId,
      result.appUrl
    );
    const notice =
      'You can view the diagram now. Claiming it to your account uses 1 scan slot' +
      (input.scanJobId
        ? ' and any platform AI tokens used during the scan.'
        : '.');
    if (!input.quiet) {
       
      console.log(`${prefix} Preview ready: ${previewUrl}`);
       
      console.log(`${prefix} ${notice}`);
    }
    if (sessionId) {
      await reportCliUsageEvent({
        sessionId,
        event: 'upload_succeeded',
        command,
        hasApiKey: false,
      });
    }
    return { previewUrl, notice };
  } catch (error) {
    if (sessionId) {
      const message = error instanceof Error ? error.message : 'Upload failed.';
      await reportCliUsageEvent({
        sessionId,
        event: 'upload_failed',
        command,
        hasApiKey: Boolean(apiKey),
        apiKey,
        errorCode: 'upload_failed',
        errorMessage: message,
      });
    }
    throw error;
  }
}
