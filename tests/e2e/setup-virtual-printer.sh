#!/usr/bin/env bash
# Creates a virtual CUPS printer ("VirtualDuplex") that writes PDFs and advertises
# two-sided and grayscale options like a real office printer, so the end-to-end
# tests can check that print settings reach the printer driver.
# Needs: cups, cups-pdf (sudo apt-get install cups cups-pdf), and a running cupsd.
set -euo pipefail
ppd="$(mktemp --suffix=.ppd)"
grep -v '^\*ColorDevice:' /usr/share/ppd/cups-pdf/CUPS-PDF_opt.ppd > "$ppd"
cat >> "$ppd" <<'PPD'
*ColorDevice: True
*OpenUI *Duplex/2-Sided Printing: PickOne
*DefaultDuplex: None
*Duplex None/Off: ""
*Duplex DuplexNoTumble/Long Edge: ""
*Duplex DuplexTumble/Short Edge: ""
*CloseUI: *Duplex
*OpenUI *ColorModel/Color Mode: PickOne
*DefaultColorModel: RGB
*ColorModel RGB/Color: ""
*ColorModel Gray/Grayscale: ""
*CloseUI: *ColorModel
PPD
lpadmin -p VirtualDuplex -E -v cups-pdf:/ -P "$ppd"
echo "VirtualDuplex ready: $(lpoptions -p VirtualDuplex -l | grep -E 'Duplex|ColorModel' | tr '\n' ' ')"
