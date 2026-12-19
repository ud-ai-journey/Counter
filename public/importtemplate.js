// The Excel template for stock, made from the same HEADERS the importer reads. The app builds it with the shop's own category list;
// tools/make-import-template.mjs builds the copy kept in public/ (with the usual boutique categories).
(function (g) {
  const EN = [
    'HOW TO FILL IN THE STOCK SHEET',
    '',
    'One row for every size and colour. Rows with the same Style code (or, if that is empty, the same Product name and Category) become one product with several sizes.',
    'Delete the three example rows (their Product name starts with "Example:") or leave them: they are skipped.',
    '',
    'Product name: required.',
    'Category: choose from the dropdown. It must be in your shop\'s list (see the Categories sheet). A new name is offered for creation when you import.',
    'Stock type: Many (the default: you have several of each size) or One piece (each is unique, like a designer saree: the quantity is always 1).',
    'Size and Colour: optional. One size per row. Do not write "M, L" in one cell: use two rows.',
    'Price with GST: the price on the tag, in rupees (1299 or ₹1,299 both work). Fill in this OR Price before GST, not both.',
    'GST %: leave empty to use your Tax and prices rules for the category and price. Type 5, 12, 18 to fix it for the product.',
    'HSN: leave empty to use the category\'s HSN.',
    'Cost price (before GST): optional. Without it, the profit report leaves the item out.',
    'Opening stock: how many pieces you have now (a whole number).',
    'Barcode: leave empty and Tillo makes one (8 digits). If your items already have barcodes, put them here (4 to 20 letters or digits). Format the column as Text so Excel does not change long numbers.',
    'SKU: leave empty and Tillo makes one from the style code, size and colour.',
    '',
    'Before anything is saved you see a preview with every problem: the row, the column and what to fix. You can import the good rows and fix the rest later.',
  ];
  // Telugu: please have a Telugu speaker check this text.
  const TE = [
    'స్టాక్ షీట్ ఎలా నింపాలి',
    '',
    'ప్రతి సైజు, రంగుకు ఒక వరుస. ఒకే Style code ఉన్న వరుసలు (అది ఖాళీగా ఉంటే ఒకే Product name, Category ఉన్నవి) ఒకే ప్రొడక్ట్‌గా, అనేక సైజులతో వస్తాయి.',
    '"Example:" తో మొదలయ్యే మూడు ఉదాహరణ వరుసలను తొలగించండి లేదా ఉంచండి: అవి వదిలివేయబడతాయి.',
    '',
    'Product name: తప్పనిసరి.',
    'Category: డ్రాప్‌డౌన్ నుంచి ఎంచుకోండి. అది మీ షాప్ జాబితాలో ఉండాలి (Categories షీట్ చూడండి).',
    'Stock type: Many (ప్రతి సైజులో చాలా పీసులు ఉంటే) లేదా One piece (ప్రతిదీ ప్రత్యేకం, డిజైనర్ చీర లాంటిది: సంఖ్య ఎప్పుడూ 1).',
    'Size, Colour: ఐచ్ఛికం. ఒక వరుసకు ఒక సైజు. ఒకే గడిలో "M, L" రాయకండి: రెండు వరుసలు వాడండి.',
    'Price with GST: ట్యాగ్‌పై ఉన్న ధర, రూపాయలలో. ఇది లేదా Price before GST నింపండి, రెండూ కాదు.',
    'GST %: ఖాళీగా ఉంచితే మీ Tax and prices నియమాలు వాడతాయి. 5, 12, 18 రాస్తే ఆ ప్రొడక్ట్‌కు స్థిరంగా ఉంటుంది.',
    'HSN: ఖాళీగా ఉంచితే కేటగిరీ HSN వాడతారు.',
    'Cost price (before GST): ఐచ్ఛికం. లేకపోతే లాభం రిపోర్ట్‌లో ఆ ఐటెమ్ లెక్కలోకి రాదు.',
    'Opening stock: ఇప్పుడు మీ దగ్గర ఎన్ని పీసులు ఉన్నాయి (పూర్ణ సంఖ్య).',
    'Barcode: ఖాళీగా ఉంచితే Tillo 8 అంకెల బార్‌కోడ్ తయారు చేస్తుంది. మీ ఐటెమ్స్‌కు ఇప్పటికే బార్‌కోడ్ ఉంటే ఇక్కడ రాయండి (4 నుంచి 20 అక్షరాలు/అంకెలు). ఈ కాలమ్‌ను Text గా ఫార్మాట్ చేయండి.',
    'SKU: ఖాళీగా ఉంచితే Tillo స్టైల్ కోడ్, సైజు, రంగుతో తయారు చేస్తుంది.',
    '',
    'ఏదైనా సేవ్ చేసే ముందు ప్రివ్యూలో ప్రతి సమస్య కనిపిస్తుంది: వరుస, కాలమ్, ఏం సరిచేయాలి. సరైన వరుసలను ఇప్పుడే ఇంపోర్ట్ చేసి మిగిలినవి తర్వాత సరిచేయవచ్చు.',
  ];
  const EXAMPLES = [
    ['KUR-0001', 'Example: Cotton kurti', 'Kurti', 'Many', 'M', 'Blue', 999, '', '', '6104', 600, 5, '', ''],
    ['KUR-0001', 'Example: Cotton kurti', 'Kurti', 'Many', 'L', 'Blue', 1199, '', '', '6104', 600, 3, '', ''],
    ['', 'Example: Silk saree', 'Saree', 'One piece', '', 'Maroon', '', 11428.57, 5, '5407', 7000, 1, '', ''],
  ];
  function build(categories) {
    const H = g.TilloImport.HEADERS, names = categories.slice(0, 280);
    return [
      { name: 'Stock', rows: [H, ...EXAMPLES], widths: [13, 30, 18, 12, 9, 12, 14, 15, 8, 10, 20, 13, 16, 20], textCols: [0, 9, 12, 13],
        lists: [{ col: 2, ref: 'Categories!$A$2:$A$300', error: 'Choose a category from the list (or add it on the Categories sheet and in Tillo).' }, { col: 3, values: ['Many', 'One piece'], error: 'Choose Many or One piece.' }] },
      { name: 'Instructions', rows: [[EN[0]], ...EN.slice(1).map((t) => [t])], widths: [120], freezeHeader: false, wrap: true, boldFirstRow: true },
      { name: 'Categories', rows: [['Your categories'], ...names.map((n) => [n])], widths: [30] },
      { name: 'Telugu notes', rows: [[TE[0]], ...TE.slice(1).map((t) => [t])], widths: [120], freezeHeader: false, wrap: true, boldFirstRow: true },
    ];
  }
  g.TilloTemplate = { build, EN, TE, EXAMPLES };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
