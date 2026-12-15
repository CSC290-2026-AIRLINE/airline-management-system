# OCR-B model for the passport scanner (Feature 6)

`ocrb_int.traineddata` is the tesseract model the counter check-in uses to read the MRZ from the webcam
(`src/features/checkin-boarding/components/PassportScan.tsx`, the counter). The stock English model cannot read the MRZ `<` filler.

- Source: https://github.com/Shreeshrii/tessdata_ocrb (integer/fast version, fine-tuned from tessdata_best `eng`
  on OCR-B MRZ text by Shree Devi Kumar)
- Commit: 0daabbebc043922effa111711a5804467bf961d4
- SHA-256: 814f0d862538249d4122db8d41807b08fd7c31181455df7f596a2ed5ce4434ee (1,453,578 bytes)
- License: Apache License 2.0, copy in `LICENSE`
