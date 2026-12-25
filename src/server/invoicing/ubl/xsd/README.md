# XSD de la factura electrónica de venta (DIAN)

Copia sin cambios de la carpeta `XSD` de la Caja de herramientas de la Factura Electrónica de Venta, versión 1.9, publicada por la DIAN (Resolución 000165 de 2023):
https://www.dian.gov.co/impuestos/factura-electronica/Documents/Caja-de-herramientas-FE-V1-9.zip

- `common/`, `maindoc/`: esquemas UBL 2.1 de OASIS y `DIAN_UBL_Structures.xsd` (extensiones `sts:`). Se omitieron los de ApplicationResponse y DebitNote, que Kopro aún no genera. `UBL-AttachedDocument-2.1.xsd` viene de la Caja de herramientas FE V1.9 (v2026-2), igual a la carpeta original en los demás esquemas.
- `invoice-with-dian-extensions.xsd`, `credit-note-with-dian-extensions.xsd`: envoltorios propios que importan la factura o la nota crédito y las extensiones DIAN.
- `attached-document.xsd`: envoltorio propio del AttachedDocument (contenedor para el adquiriente).

Solo se usan en las pruebas (`xmllint --schema`). Si la DIAN publica otra versión del anexo, reemplaza la carpeta completa.
