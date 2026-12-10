export function initUpload({ $, apiUrl, t, notify, state, saveState, updateProjectUI }) {
  const uploadFile = (file) => {
    if (!file || state.uploading) return;
    const mimeType = String(file.type || '').toLowerCase();
    const zipMime = mimeType === 'application/zip' || mimeType === 'application/x-zip'
      || mimeType === 'application/x-zip-compressed' || mimeType === 'multipart/x-zip'
      || mimeType.endsWith('+zip');
    if (!String(file.name || '').toLowerCase().endsWith('.zip') && !zipMime) {
      notify(t('errors.zipOnly'), 'error');
      return;
    }
    if (!file.size) {
      notify(t('errors.emptyZip'), 'error');
      return;
    }

    const form = new FormData();
    form.append('file', file);
    state.uploading = true;
    $('#uploadProgress').hidden = false;
    $('#uploadFileName').textContent = file.name;
    $('#uploadPercent').textContent = '0%';
    $('#progressBar').style.width = '0%';
    $('#browseButton').disabled = true;

    const request = new XMLHttpRequest();
    const endpoint = apiUrl('/api/files/upload');
    request.open('POST', endpoint);
    let endpointOrigin = endpoint;
    try { endpointOrigin = new URL(endpoint, window.location.href).origin; } catch (_) { /* Keep the configured endpoint as a fallback. */ }
    request.timeout = 10 * 60 * 1000;
    const finishUpload = () => {
      state.uploading = false;
      $('#browseButton').disabled = false;
    };
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      $('#uploadPercent').textContent = `${percent}%`;
      $('#progressBar').style.width = `${percent}%`;
    });
    request.addEventListener('load', async () => {
      try {
        if (request.status < 200 || request.status >= 300) {
          let message = '';
          try {
            const body = JSON.parse(request.responseText);
            const serverMessage = body?.message ?? body?.error ?? body?.detail;
            message = typeof serverMessage === 'string' ? serverMessage.trim().slice(0, 180) : '';
          } catch (_) { /* Use the friendly status message for non-JSON errors. */ }
          const detail = message ? ` Server says: ${message}` : '';
          const statusMessage = request.status === 401 ? t('errors.uploadUnauthorized', { endpoint: endpointOrigin, detail })
            : request.status === 403 ? t('errors.uploadForbidden', { endpoint: endpointOrigin, detail })
              : request.status === 413 ? t('errors.uploadTooLarge')
            : request.status === 415 ? t('errors.uploadType')
              : request.status === 422 ? t('errors.invalidArchive')
                : request.status >= 500 ? t('errors.uploadServer') : '';
          throw new Error(statusMessage || `${t('errors.uploadFailed')} (${request.status})${detail}`);
        }
        const data = JSON.parse(request.responseText);
        if (!data.id) throw new Error(t('errors.badUpload'));
        state.zipId = String(data.id);
        state.filename = String(data.filename || file.name);
        state.extracted = false;
        state.files = [];
        state.repo = '';
        state.branch = 'main';
        state.repackedUrl = '';
        $('#token').value = '';
        $('#branch').value = 'main';
        $('#selectedFile').hidden = true;
        await saveState();
        updateProjectUI();
        notify(t('success.uploaded'));
      } catch (error) {
        notify(error.message || t('errors.uploadFailed'), 'error');
      } finally {
        finishUpload();
        window.setTimeout(() => { $('#uploadProgress').hidden = true; }, 700);
      }
    });
    request.addEventListener('error', () => {
      finishUpload();
      $('#uploadProgress').hidden = true;
      notify(t('errors.network'), 'error');
    });
    request.addEventListener('timeout', () => {
      finishUpload();
      $('#uploadProgress').hidden = true;
      notify(t('errors.uploadTimeout'), 'error');
    });
    request.addEventListener('abort', () => {
      finishUpload();
      $('#uploadProgress').hidden = true;
    });
    try {
      request.send(form);
    } catch (_) {
      finishUpload();
      $('#uploadProgress').hidden = true;
      notify(t('errors.network'), 'error');
    }
  };

  $('#dropZone').addEventListener('click', (event) => {
    if (!event.target.closest('#browseButton')) $('#zipInput').click();
  });
  $('#dropZone').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('#zipInput').click();
    }
  });
  $('#browseButton').addEventListener('click', (event) => {
    event.stopPropagation();
    $('#zipInput').click();
  });
  $('#zipInput').addEventListener('change', (event) => {
    uploadFile(event.target.files?.[0]);
    event.target.value = '';
  });
  ['dragenter', 'dragover'].forEach((name) => $('#dropZone').addEventListener(name, (event) => {
    event.preventDefault();
    $('#dropZone').classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach((name) => $('#dropZone').addEventListener(name, (event) => {
    event.preventDefault();
    $('#dropZone').classList.remove('dragging');
  }));
  $('#dropZone').addEventListener('drop', (event) => uploadFile(event.dataTransfer?.files?.[0]));
}
