const open = (url) => { chrome.tabs.create({ url }); window.close(); };
document.getElementById('inv').addEventListener('click', () =>
  open('https://www.linkedin.com/mynetwork/invitation-manager/received/'));
document.getElementById('grow').addEventListener('click', () =>
  open('https://www.linkedin.com/mynetwork/grow/'));
