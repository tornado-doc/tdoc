import React, { forwardRef, useCallback } from 'react';
import { FileImportDialog } from './sheet-import.jsx';
import { PDF_ACCEPT, importPdfDocument, pdfErrorText } from './pdf-import.js';

export { isPdfFile } from './pdf-import.js';

// Import a PDF as a doc (flag pdfImport): New › Doc › "Import a PDF", or a
// .pdf dropped on My docs. The conversion is pdf-import.js; this is its
// dialog (the sheet import's FileImportDialog) and its file chooser.

// The sheet import's dialog (FileImportDialog), for a PDF: `start` imports
// at once (chosen from the menu), otherwise it asks first (dropped on the
// page). A PDF with no text layer still imports; the doc opens, and the
// warning is not worth a second dialog (the CLI prints it).
export function PdfImportDialog({ file, team, start = false, onClose }) {
  const importFile = useCallback((onProgress) => importPdfDocument(file, team, { onProgress }), [file, team]);
  return (
    <FileImportDialog
      file={file}
      start={start}
      onClose={onClose}
      title="Import PDF"
      action="Import PDF"
      failedTitle="Could not import this PDF"
      about="Each page becomes a picture of the page with its text over it, so people can select words or draw a box to comment, and agents see the page number."
      working={(progress) => (progress
        ? `${progress.pass ? 'Making the pages smaller to fit' : 'Reading the pages'}: ${progress.page} of ${progress.pages}…`
        : 'Reading the PDF…')}
      importFile={importFile}
      errorText={pdfErrorText}
    />
  );
}

// The file chooser behind New › Doc › Import a PDF (in the hub, like the
// sheet chooser: the menu unmounts its items when it closes).
export const PdfFilePicker = forwardRef(function PdfFilePicker({ onFile }, ref) {
  return (
    <input
      ref={ref}
      type="file"
      accept={PDF_ACCEPT}
      hidden
      aria-label="PDF to import"
      data-testid="pdf-import-input"
      onChange={(event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (file) onFile(file);
      }}
    />
  );
});
