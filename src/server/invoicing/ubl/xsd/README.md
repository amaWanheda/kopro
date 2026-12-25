# XSD de la factura electrónica de venta (DIAN)

Copia sin cambios de la carpeta `XSD` de la Caja de herramientas de la Factura Electrónica de Venta, versión 1.9, publicada por la DIAN (Resolución 000165 de 2023):
https://www.dian.gov.co/impuestos/factura-electronica/Documents/Caja-de-herramientas-FE-V1-9.zip

- `common/`, `maindoc/`: esquemas UBL 2.1 de OASIS y `DIAN_UBL_Structures.xsd` (extensiones `sts:`). Se omitieron los de ApplicationResponse, AttachedDocument y DebitNote, que Kopro aún no genera.
- `invoice-with-dian-extensions.xsd`: envoltorio propio que importa la factura y las extensiones DIAN.

Solo se usan en las pruebas (`xmllint --schema`). Si la DIAN publica otra versión del anexo, reemplaza la carpeta completa.
