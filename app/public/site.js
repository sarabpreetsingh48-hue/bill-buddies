// Small helpers in the visitor's browser. The website also works without them.

// Make chosen photos smaller before sending, the right way up, and show a preview.
document.querySelectorAll('input[type=file]').forEach(input => input.addEventListener('change', async () => {
  input.parentElement.querySelectorAll('.preview, .late').forEach(x => x.remove());
  const file = input.files[0];
  if (!file) return;
  try {
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const small = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
    if (input.files[0] !== file) return; // another photo was chosen meanwhile
    const list = new DataTransfer();
    list.items.add(new File([small], 'photo.jpg', { type: 'image/jpeg' }));
    input.files = list.files;
    const show = Object.assign(new Image(), { src: URL.createObjectURL(small), alt: 'Your chosen photo', className: 'preview' });
    input.after(show);
  } catch {
    input.value = '';
    input.after(Object.assign(document.createElement('span'), { className: 'late', textContent: 'This photo could not be opened. Please choose a JPEG or PNG photo.' }));
  }
}));

// A double click must not send a form twice.
document.querySelectorAll('form').forEach(form => form.addEventListener('submit', e => {
  if (form.dataset.sent) return e.preventDefault();
  form.dataset.sent = 'yes';
}));
addEventListener('pageshow', () => document.querySelectorAll('form').forEach(form => delete form.dataset.sent));
