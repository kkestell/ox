function attribute(element, name) {
    try { return element.attributes.byName(name).value(); } catch (_) { return null; }
}

function run() {
    var processes = Application('System Events').processes;
    for (var attempt = 0; attempt < 30; attempt++) {
        var apps = processes.whose({name: 'Ox'})();
        for (var i = 0; i < apps.length; i++) {
            if (!String(apps[i].file().posixPath()).endsWith('/apple/build/Ox.app')) continue;
            var process = processes.byName('Ox');
            var windows = process.windows();
            if (!windows.length) continue;
            var elements = process.windows[0].entireContents();
            var rows = elements.filter(function (e) {
                if (e.role() !== 'AXGroup') return false;
                var id = attribute(e, 'AXIdentifier');
                return id === 'row-tool' || id === 'row-shell-completion';
            });
            if (!rows.some(function (e) { return attribute(e, 'AXIdentifier') === 'row-shell-completion'; })) continue;
            rows.forEach(function (row) {
                row.buttons().forEach(function (button) {
                    if (button.value() === 'Collapsed') button.actions.byName('AXPress').perform();
                });
            });
            return String(apps[i].unixId());
        }
        delay(0.25);
    }
    throw new Error('Mac Ox did not show the shell demo transcript');
}
