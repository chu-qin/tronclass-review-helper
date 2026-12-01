const link = document.querySelector("#open-review");
if (/^#\d+$/.test(location.hash)) link.hash = location.hash;
