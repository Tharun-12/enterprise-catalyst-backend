const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const db = require("../db");

const productUploadDir = "uploads/products";
const pdfUploadDir = "uploads/pdfs";

// Ensure upload directories exist
if (!fs.existsSync(productUploadDir)) {
    fs.mkdirSync(productUploadDir, { recursive: true });
}
if (!fs.existsSync(pdfUploadDir)) {
    fs.mkdirSync(pdfUploadDir, { recursive: true });
}

// Multer Storage Configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        if (file.fieldname === "images" || file.fieldname === "product_images") {
            cb(null, productUploadDir);
        } else if (file.fieldname === "product_details_pdf") {
            cb(null, pdfUploadDir);
        } else {
            cb(null, productUploadDir);
        }
    },
    filename: (req, file, cb) => {
        const unique = Date.now() + "-" + Math.round(Math.random() * 1e9);
        cb(null, unique + path.extname(file.originalname));
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file.fieldname === "images" || file.fieldname === "product_images") {
            // Accept ANY image format the browser reports, instead of a hardcoded
            // whitelist. This covers AVIF, HEIC/HEIF, BMP, TIFF, SVG, and anything
            // else with an "image/*" mimetype, not just jpeg/png/webp/gif.
            // Some browsers/OS send a generic "application/octet-stream" for newer
            // formats like AVIF, so we also allow known image extensions as a
            // fallback even when the mimetype isn't a clean "image/*" string.
            const imageExtPattern = /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp|tiff?|svg|ico|apng)$/i;
            const isImageMime = file.mimetype && file.mimetype.startsWith("image/");
            const hasImageExt = imageExtPattern.test(file.originalname);

            if (isImageMime || hasImageExt) {
                return cb(null, true);
            }
            return cb(new Error("Only image files are allowed"));
        }
        if (file.fieldname === "product_details_pdf") {
            const ext = path.extname(file.originalname).toLowerCase();
            if (ext === ".pdf") {
                return cb(null, true);
            }
            return cb(new Error("Only PDF files are allowed"));
        }
        cb(null, true);
    },
});

function uploadWithLogging(multerMiddleware, routeLabel) {
    return (req, res, next) => {
        multerMiddleware(req, res, (err) => {
            if (err) {
                console.error(`Multer error on ${routeLabel}:`, err.message);
                return res.status(400).json({ error: err.message });
            }
            next();
        });
    };
}

// Helper: image_url in the DB may be null, a single legacy path, or a
// JSON-encoded array of paths (multi-image format). Always normalize to an array.
function parseStoredImages(raw) {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(Boolean) : [raw];
    } catch (e) {
        return [raw];
    }
}

function deleteStoredImages(raw) {
    const images = parseStoredImages(raw);
    images.forEach((imgPath) => {
        const imgFilePath = path.join(productUploadDir, path.basename(imgPath));
        try {
            if (fs.existsSync(imgFilePath)) {
                fs.unlinkSync(imgFilePath);
            }
        } catch (err) {
            console.error("Error deleting image:", err);
        }
    });
}

// Clone: make an independent copy of an uploaded file and return its new name.
// Returns null if the source file does not exist.
function copyUpload(dir, storedPath) {
    const source = path.join(dir, path.basename(storedPath));
    if (!fs.existsSync(source)) return null;
    const newName = Date.now() + "-" + Math.round(Math.random() * 1e9) + path.extname(source);
    fs.copyFileSync(source, path.join(dir, newName));
    return newName;
}

// ============================================
// PRODUCT CRUD OPERATIONS
// ============================================

// CREATE PRODUCT
router.post(
    "/",
    uploadWithLogging(upload.fields([{ name: "product_details_pdf", maxCount: 1 }]), "POST /api/products"),
    async (req, res) => {
        try {
            const {
                product_name,
                product_code,
                category_id,
                sub_category_id,
                product_brand,
                product_description,
                extra_information,
                warranty,
                product_series,
                specifications,
                discount,
                copy_pdf
            } = req.body;

            if (!product_code) {
                return res.status(400).json({
                    success: false,
                    error: "Product code is required. Please enter a unique product code."
                });
            }

            let pdfFile = "";
            if (req.files && req.files["product_details_pdf"]) {
                pdfFile = req.files["product_details_pdf"][0].filename;
            } else if (copy_pdf) {
                pdfFile = copyUpload(pdfUploadDir, copy_pdf) || "";
            }

            let specsJson = null;
            if (specifications) {
                try {
                    specsJson = typeof specifications === 'string'
                        ? JSON.parse(specifications)
                        : specifications;
                } catch (e) {
                    specsJson = null;
                }
            }

            const sql = `
                INSERT INTO products (
                    product_name, product_code, category_id, sub_category_id, product_brand,
                    product_details_pdf, product_description, extra_information, warranty,
                    product_series, specifications, discount
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;

            const [result] = await db.query(sql, [
                product_name,
                product_code,
                category_id || null,
                sub_category_id || null,
                product_brand || null,
                pdfFile,
                product_description || null,
                extra_information || null,
                warranty || null,
                product_series || null,
                specsJson ? JSON.stringify(specsJson) : null,
                discount || null
            ]);

            res.status(201).json({
                success: true,
                message: "Product added successfully",
                id: result.insertId,
                product_code: product_code
            });
        } catch (error) {
            console.error("Error in product creation:", error);
            if (error.code === 'ER_DUP_ENTRY') {
                return res.status(400).json({
                    success: false,
                    error: "Product code already exists. Please enter a unique product code."
                });
            }
            res.status(500).json({ error: error.message });
        }
    }
);

// GET PRODUCTS WITH VARIANTS
router.get("/products-with-variants", async (req, res) => {
    try {
        const sql = `
            SELECT p.*,
                   c.category_name,
                   cs.subcategory_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            LEFT JOIN category_subcategories cs ON p.sub_category_id = cs.id
            ORDER BY p.id DESC
        `;

        const [products] = await db.query(sql);

        for (const product of products) {
            if (product.specifications && typeof product.specifications === 'string') {
                try {
                    product.specifications = JSON.parse(product.specifications);
                } catch (e) {
                    product.specifications = {};
                }
            }

            const [variants] = await db.query(
                "SELECT * FROM product_variants WHERE product_id = ? ORDER BY id",
                [product.id]
            );
            product.variants = variants;
        }

        res.json(products);
    } catch (error) {
        console.error("Error in products-with-variants:", error);
        res.status(500).json(error);
    }
});

// GET SINGLE PRODUCT WITH VARIANTS
router.get("/products-with-variants/:id", async (req, res) => {
    try {
        const [productResult] = await db.query(
            `
            SELECT p.*,
                   c.category_name,
                   cs.subcategory_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            LEFT JOIN category_subcategories cs ON p.sub_category_id = cs.id
            WHERE p.id = ?
            `,
            [req.params.id]
        );

        if (!productResult.length) {
            return res.status(404).json({ message: "Product not found" });
        }

        const product = productResult[0];

        if (product.specifications && typeof product.specifications === 'string') {
            try {
                product.specifications = JSON.parse(product.specifications);
            } catch (e) {
                product.specifications = {};
            }
        }

        const [variants] = await db.query(
            "SELECT * FROM product_variants WHERE product_id = ? ORDER BY id",
            [product.id]
        );

        // image_url is returned as-is (either null, a single legacy path,
        // or a JSON array string) — the frontend normalizes it via parseImageUrls().
        product.variants = variants;
        res.json(product);
    } catch (error) {
        console.error("Error in single product-with-variants:", error);
        res.status(500).json(error);
    }
});

// UPDATE PRODUCT
router.put(
    "/:id",
    uploadWithLogging(upload.fields([{ name: "product_details_pdf", maxCount: 1 }]), "PUT /api/products/:id"),
    async (req, res) => {
        try {
            const {
                product_name,
                product_code,
                category_id,
                sub_category_id,
                product_brand,
                product_description,
                extra_information,
                warranty,
                existing_pdf,
                product_series,
                specifications,
                discount
            } = req.body;

            let finalPdf = existing_pdf || "";

            if (req.files && req.files["product_details_pdf"]) {
                if (existing_pdf) {
                    const oldPdfPath = path.join(pdfUploadDir, existing_pdf);
                    try {
                        if (fs.existsSync(oldPdfPath)) {
                            fs.unlinkSync(oldPdfPath);
                        }
                    } catch (err) {
                        console.error("Error deleting old PDF:", err);
                    }
                }
                finalPdf = req.files["product_details_pdf"][0].filename;
            }

            const [existingProduct] = await db.query(
                "SELECT product_code, category_id, sub_category_id, product_brand FROM products WHERE id = ?",
                [req.params.id]
            );

            if (existingProduct.length === 0) {
                return res.status(404).json({ error: "Product not found" });
            }

            const finalProductCode = product_code || existingProduct[0].product_code;
            const finalCategoryId = category_id !== undefined && category_id !== null && category_id !== ''
                ? category_id
                : existingProduct[0].category_id;
            const finalSubCategoryId = sub_category_id !== undefined && sub_category_id !== null && sub_category_id !== ''
                ? sub_category_id
                : existingProduct[0].sub_category_id;
            const finalBrand = product_brand !== undefined && product_brand !== null && product_brand !== ''
                ? product_brand
                : existingProduct[0].product_brand;

            let specsJson = null;
            if (specifications) {
                try {
                    specsJson = typeof specifications === 'string'
                        ? JSON.parse(specifications)
                        : specifications;
                } catch (e) {
                    specsJson = null;
                }
            }

            const sql = `
                UPDATE products SET
                    product_name=?, product_code=?, category_id=?, sub_category_id=?,
                    product_brand=?, product_details_pdf=?, product_description=?,
                    extra_information=?, warranty=?, product_series=?, specifications=?,
                    discount=?
                WHERE id=?
            `;

            await db.query(sql, [
                product_name,
                finalProductCode,
                finalCategoryId,
                finalSubCategoryId,
                finalBrand,
                finalPdf,
                product_description || null,
                extra_information || null,
                warranty || null,
                product_series || null,
                specsJson ? JSON.stringify(specsJson) : null,
                discount || null,
                req.params.id,
            ]);

            res.json({ success: true, message: "Product updated successfully" });
        } catch (error) {
            console.error("Error in product update:", error);
            res.status(500).json(error);
        }
    }
);

// DELETE PRODUCT
router.delete("/:id", async (req, res) => {
    try {
        const productId = parseInt(req.params.id, 10);

        const [product] = await db.query(
            "SELECT product_details_pdf FROM products WHERE id = ?",
            [productId]
        );

        if (product.length > 0 && product[0].product_details_pdf) {
            const pdfPath = path.join(pdfUploadDir, product[0].product_details_pdf);
            try {
                if (fs.existsSync(pdfPath)) {
                    fs.unlinkSync(pdfPath);
                }
            } catch (err) {
                console.error("Error deleting PDF:", err);
            }
        }

        // Clean up variant images too, since they're being cascade-deleted
        const [productVariants] = await db.query(
            "SELECT image_url FROM product_variants WHERE product_id = ?",
            [productId]
        );
        productVariants.forEach((v) => deleteStoredImages(v.image_url));

        await db.query("DELETE FROM product_variants WHERE product_id = ?", [productId]);
        await db.query("DELETE FROM products WHERE id = ?", [productId]);

        res.json({ success: true, message: "Product deleted successfully" });
    } catch (error) {
        console.error("Error deleting product:", error);
        res.status(500).json(error);
    }
});

// ============================================
// VARIANT OPERATIONS
// ============================================

// CREATE VARIANT
router.post(
    "/variants",
    uploadWithLogging(upload.array("images", 5), "POST /api/products/variants"),
    async (req, res) => {
        try {
            const {
                product_id,
                variant_name,
                part_code,
                description,
                spec_type,
                color,
                size,
                min_price,
                max_price,
                availability,
                datasheet_url,
                stock,
                category_id,
                sub_category_id,
                brand_name,
                copy_images
            } = req.body;

            console.log("Creating variant with data:", req.body, "files:", req.files ? req.files.length : 0);

            if (!product_id || !variant_name || !part_code || !min_price || !max_price) {
                return res.status(400).json({
                    success: false,
                    error: "product_id, variant_name, part_code, min_price, and max_price are required"
                });
            }

            // Store EVERY uploaded image (not just the first one) as a
            // JSON-encoded array in image_url.
            let uploadedImages = (req.files || []).map((f) => `/uploads/products/${f.filename}`);

            // Clone: no new files, so copy the source variant's images
            if (uploadedImages.length === 0) {
                uploadedImages = parseStoredImages(copy_images)
                    .map((img) => copyUpload(productUploadDir, img))
                    .filter(Boolean)
                    .map((name) => `/uploads/products/${name}`);
            }

            // At least one image is mandatory for every variant.
            if (uploadedImages.length === 0) {
                return res.status(400).json({
                    success: false,
                    error: "At least one image is required for the variant"
                });
            }

            const imageUrlValue = JSON.stringify(uploadedImages);

            const insertSql = `
                INSERT INTO product_variants (
                    product_id, variant_name, part_code,
                    description, spec_type, color, size, min_price, max_price,
                    availability, datasheet_url, image_url, stock,
                    category_id, sub_category_id, brand
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;

            const [insertResult] = await db.query(insertSql, [
                product_id,
                variant_name,
                part_code,
                description || null,
                spec_type || null,
                color || null,
                size || null,
                min_price,
                max_price,
                availability || null,
                datasheet_url || null,
                imageUrlValue,
                stock || 100,
                category_id || null,
                sub_category_id || null,
                brand_name || null
            ]);

            res.status(201).json({
                success: true,
                message: "Variant added successfully",
                id: insertResult.insertId,
                images: uploadedImages
            });
        } catch (error) {
            console.error("Error in variant creation:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

// UPDATE VARIANT
router.put(
    "/variants/:id",
    uploadWithLogging(upload.array("images", 5), "PUT /api/products/variants/:id"),
    async (req, res) => {
        try {
            const variantId = parseInt(req.params.id, 10);
            const {
                product_id,
                variant_name,
                part_code,
                description,
                spec_type,
                color,
                size,
                min_price,
                max_price,
                availability,
                datasheet_url,
                stock,
                keep_image,
                category_id,
                sub_category_id,
                brand_name
            } = req.body;

            console.log("Updating variant:", variantId, req.body, "files:", req.files ? req.files.length : 0);

            const [variantResult] = await db.query(
                "SELECT * FROM product_variants WHERE id = ?",
                [variantId]
            );

            if (variantResult.length === 0) {
                return res.status(404).json({ success: false, error: "Variant not found" });
            }

            const existingVariant = variantResult[0];
            let imageUrlValue = existingVariant.image_url;

            if (req.files && req.files.length > 0) {
                // New images were uploaded — replace the old set entirely.
                deleteStoredImages(existingVariant.image_url);
                const newImages = req.files.map((f) => `/uploads/products/${f.filename}`);
                imageUrlValue = JSON.stringify(newImages);
            } else if (keep_image === 'false' || keep_image === false) {
                // User explicitly removed images and didn't upload replacements.
                deleteStoredImages(existingVariant.image_url);
                imageUrlValue = null;
            }
            // else: no new files and keep_image !== 'false' -> leave existing images untouched

            // A variant must never end up with zero images. If the resulting
            // state has no image at all (e.g. images were removed and nothing new
            // was uploaded), reject the update instead of saving an imageless variant.
            const remainingImages = parseStoredImages(imageUrlValue);
            if (remainingImages.length === 0) {
                return res.status(400).json({
                    success: false,
                    error: "At least one image is required for the variant. Please upload an image before saving."
                });
            }

            const updateSql = `
                UPDATE product_variants SET
                    product_id = ?,
                    variant_name = ?,
                    part_code = ?,
                    description = ?,
                    spec_type = ?,
                    color = ?,
                    size = ?,
                    min_price = ?,
                    max_price = ?,
                    availability = ?,
                    datasheet_url = ?,
                    image_url = ?,
                    stock = ?,
                    category_id = ?,
                    sub_category_id = ?,
                    brand = ?
                WHERE id = ?
            `;

            await db.query(updateSql, [
                product_id || existingVariant.product_id,
                variant_name || existingVariant.variant_name,
                part_code || existingVariant.part_code,
                description !== undefined ? description : existingVariant.description,
                spec_type !== undefined ? spec_type : existingVariant.spec_type,
                color !== undefined ? color : existingVariant.color,
                size !== undefined ? size : existingVariant.size,
                min_price !== undefined ? min_price : existingVariant.min_price,
                max_price !== undefined ? max_price : existingVariant.max_price,
                availability !== undefined ? availability : existingVariant.availability,
                datasheet_url !== undefined ? datasheet_url : existingVariant.datasheet_url,
                imageUrlValue,
                stock !== undefined ? stock : existingVariant.stock,
                category_id !== undefined ? category_id : existingVariant.category_id,
                sub_category_id !== undefined ? sub_category_id : existingVariant.sub_category_id,
                brand_name !== undefined ? brand_name : existingVariant.brand,
                variantId
            ]);

            res.json({
                success: true,
                message: "Variant updated successfully",
                id: variantId
            });
        } catch (error) {
            console.error("Error updating variant:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

// DELETE VARIANT
router.delete("/variants/:id", async (req, res) => {
    try {
        const variantId = parseInt(req.params.id, 10);

        const [variant] = await db.query(
            "SELECT image_url FROM product_variants WHERE id = ?",
            [variantId]
        );

        if (variant.length > 0 && variant[0].image_url) {
            deleteStoredImages(variant[0].image_url);
        }

        await db.query("DELETE FROM product_variants WHERE id = ?", [variantId]);
        res.json({ success: true, message: "Variant deleted successfully" });
    } catch (error) {
        console.error("Error deleting variant:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET VARIANTS BY PRODUCT
router.get("/variants/:productId", async (req, res) => {
    try {
        const productId = parseInt(req.params.productId, 10);

        if (isNaN(productId)) {
            return res.status(400).json({
                success: false,
                error: "Invalid product ID"
            });
        }

        const [variants] = await db.query(
            "SELECT * FROM product_variants WHERE product_id = ? ORDER BY id",
            [productId]
        );
        res.json(variants);
    } catch (error) {
        console.error("Error fetching variants:", error);
        res.status(500).json(error);
    }
});

// ============================================
// SPECIFICATIONS OPERATIONS
// ============================================

// GET ALL SPECIFICATIONS
router.get("/specifications", async (req, res) => {
    try {
        const [specs] = await db.query(
            `SELECT s.*,
                    c.category_name,
                    cs.subcategory_name
             FROM specifications s
             LEFT JOIN product_categories c ON s.category_id = c.id
             LEFT JOIN category_subcategories cs ON s.sub_category_id = cs.id`
        );

        for (const spec of specs) {
            if (spec.product_specifications && typeof spec.product_specifications === 'string') {
                try {
                    spec.product_specifications = JSON.parse(spec.product_specifications);
                } catch (e) {
                    spec.product_specifications = [];
                }
            }
        }

        res.json({
            success: true,
            data: specs
        });
    } catch (error) {
        console.error("Error fetching specifications:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET SPECIFICATION BY ID
router.get("/specifications/:id", async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);

        const [specs] = await db.query(
            `SELECT s.*,
                    c.category_name,
                    cs.subcategory_name
             FROM specifications s
             LEFT JOIN product_categories c ON s.category_id = c.id
             LEFT JOIN category_subcategories cs ON s.sub_category_id = cs.id
             WHERE s.id = ?`,
            [id]
        );

        if (specs.length === 0) {
            return res.status(404).json({
                success: false,
                error: "Specification not found"
            });
        }

        if (specs[0].product_specifications && typeof specs[0].product_specifications === 'string') {
            try {
                specs[0].product_specifications = JSON.parse(specs[0].product_specifications);
            } catch (e) {
                specs[0].product_specifications = [];
            }
        }

        res.json({
            success: true,
            data: specs[0]
        });
    } catch (error) {
        console.error("Error fetching specification:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET SPECIFICATIONS BY CATEGORY AND SUBCATEGORY
router.get("/specifications/category/:categoryId/subcategory/:subCategoryId", async (req, res) => {
    try {
        const categoryId = parseInt(req.params.categoryId, 10);
        const subCategoryId = parseInt(req.params.subCategoryId, 10);

        const [specs] = await db.query(
            `SELECT s.*,
                    c.category_name,
                    cs.subcategory_name
             FROM specifications s
             LEFT JOIN product_categories c ON s.category_id = c.id
             LEFT JOIN category_subcategories cs ON s.sub_category_id = cs.id
             WHERE s.category_id = ? AND s.sub_category_id = ?`,
            [categoryId, subCategoryId]
        );

        if (specs.length === 0) {
            return res.json({
                success: true,
                data: null,
                message: "No specifications found for this category and subcategory"
            });
        }

        if (specs[0].product_specifications && typeof specs[0].product_specifications === 'string') {
            try {
                specs[0].product_specifications = JSON.parse(specs[0].product_specifications);
            } catch (e) {
                specs[0].product_specifications = [];
            }
        }

        res.json({
            success: true,
            data: specs[0]
        });
    } catch (error) {
        console.error("Error fetching specifications:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

module.exports = router;