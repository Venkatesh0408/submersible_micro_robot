import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

// Helper function to convert external image URLs to base64 Data URLs
const loadImageAsDataUrl = (url) => {
    return new Promise((resolve) => {
        if (!url) return resolve(null);
        if (url.startsWith("data:")) return resolve(url);

        const img = new Image();
        img.crossOrigin = "Anonymous";
        img.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                const ctx = canvas.getContext("2d");
                ctx.drawImage(img, 0, 0);
                resolve(canvas.toDataURL("image/jpeg", 0.85));
            } catch (e) {
                console.warn("Canvas export failed for image:", e);
                resolve(null);
            }
        };
        img.onerror = () => {
            console.warn("Failed to load image for PDF:", url);
            resolve(null);
        };
        img.src = url;
    });
};

const getConditionColor = (condition) => {
    const c = String(condition || "").toUpperCase();
    if (c === "GOOD") return [34, 197, 94];
    if (c === "OBSERVATION") return [56, 189, 248];
    if (c === "CRITICAL") return [220, 38, 38];
    if (c === "NEEDS ATTENTION") return [217, 119, 6];
    return [100, 116, 139];
};

const sanitizeFilePart = (val, fallback) =>
    String(val || fallback)
        .replace(/[^a-zA-Z0-9]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "") || fallback;

export const generateInspectionReport = async (item) => {
    const doc = new jsPDF();
    const imageDataUrl = item.image ? await loadImageAsDataUrl(item.image) : null;
    const detections = Array.isArray(item.detections) ? item.detections : [];
    const primary = detections[0] || null;

    // Header Banner
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, 210, 32, 'F');

    doc.setTextColor(34, 211, 238);
    doc.setFontSize(18);
    doc.setFont("helvetica", "bold");
    doc.text("SUBMERSIBLE MICRO ROBOT", 15, 14);

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(10.5);
    doc.setFont("helvetica", "normal");
    doc.text("AI VISUAL INSPECTION REPORT", 15, 24);

    doc.setFontSize(8.5);
    doc.setTextColor(200, 200, 200);
    doc.text(`Report ID: #${item.id || Date.now()}`, 195, 14, { align: 'right' });
    doc.text(`Generated: ${new Date().toLocaleString()}`, 195, 22, { align: 'right' });

    let yPos = 38;

    // 1. Metadata Box
    doc.setFillColor(245, 247, 250);
    doc.roundedRect(14, yPos, 182, 46, 3, 3, 'F');
    doc.setDrawColor(210, 215, 225);
    doc.roundedRect(14, yPos, 182, 46, 3, 3, 'S');

    doc.setTextColor(15, 23, 42);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text(`INSPECTION METADATA`, 18, yPos + 8);

    doc.setFontSize(9);
    doc.text("Mission Name:", 18, yPos + 16);
    doc.setFont("helvetica", "normal");
    doc.text(`${item.missionName || 'MANUAL'}`, 48, yPos + 16);

    doc.setFont("helvetica", "bold");
    doc.text("Target Area:", 18, yPos + 23);
    doc.setFont("helvetica", "normal");
    doc.text(`${item.inspectionArea || 'Live Inspection'}`, 48, yPos + 23);

    doc.setFont("helvetica", "bold");
    doc.text("Source / Scene:", 18, yPos + 30);
    doc.setFont("helvetica", "normal");
    doc.text(`${item.source || 'Captured Image'}  •  ${item.sceneType || 'General Scene'}`, 48, yPos + 30);

    if (item.address) {
        doc.setFont("helvetica", "bold");
        doc.text("Location:", 18, yPos + 37);
        doc.setFont("helvetica", "normal");
        doc.text(doc.splitTextToSize(String(item.address), 85), 48, yPos + 37);
    }

    doc.setFont("helvetica", "bold");
    doc.text("Captured:", 118, yPos + 16);
    doc.setFont("helvetica", "normal");
    doc.text(new Date(item.timestamp || Date.now()).toLocaleString(), 138, yPos + 16);

    if (item.lat && item.lng) {
        doc.setFont("helvetica", "bold");
        doc.text("GPS Coords:", 118, yPos + 23);
        doc.setFont("helvetica", "normal");
        doc.text(`${Number(item.lat).toFixed(5)} N, ${Number(item.lng).toFixed(5)} E`, 140, yPos + 23);
    }

    doc.setFont("helvetica", "bold");
    doc.text("Status:", 118, yPos + 30);
    const [cr, cg, cb] = getConditionColor(item.overallCondition);
    doc.setTextColor(cr, cg, cb);
    doc.text(
        `${item.overallCondition || 'ANALYZED'}${item.accuracy != null ? ` (${item.accuracy}%)` : ''}`,
        134,
        yPos + 30
    );

    yPos += 52;

    // 2. Captured Frame Snapshot
    if (imageDataUrl) {
        try {
            doc.setFillColor(240, 243, 248);
            doc.rect(14, yPos, 182, 54, 'F');
            doc.setDrawColor(200, 210, 225);
            doc.rect(14, yPos, 182, 54, 'S');

            doc.addImage(imageDataUrl, 'JPEG', 18, yPos + 4, 76, 46);

            doc.setTextColor(15, 23, 42);
            doc.setFontSize(10);
            doc.setFont("helvetica", "bold");
            doc.text("CAPTURED FRAME OVERVIEW", 100, yPos + 11);

            doc.setFontSize(8.5);
            doc.setFont("helvetica", "bold");
            doc.text("Primary Finding:", 100, yPos + 20);
            doc.setFont("helvetica", "normal");
            const primaryLabel = primary?.type || item.defectType || item.sceneType || "No defects detected";
            doc.text(doc.splitTextToSize(String(primaryLabel), 62), 130, yPos + 20);

            doc.setFont("helvetica", "bold");
            doc.text("Severity:", 100, yPos + 29);
            doc.setFont("helvetica", "normal");
            doc.text(
                primary?.severity || item.severity || (item.overallCondition === "GOOD" ? "NONE" : "INFO"),
                130,
                yPos + 29
            );

            doc.setFont("helvetica", "bold");
            doc.text("Items Listed:", 100, yPos + 36);
            doc.setFont("helvetica", "normal");
            doc.text(String(detections.length), 130, yPos + 36);

            doc.setFont("helvetica", "bold");
            doc.text("Scene Type:", 100, yPos + 43);
            doc.setFont("helvetica", "normal");
            doc.text(doc.splitTextToSize(String(item.sceneType || "General Scene"), 62), 130, yPos + 43);

            yPos += 60;
        } catch (e) {
            console.error("Image rendering in PDF failed:", e);
            yPos += 6;
        }
    }

    // 3. Factual Visual Summary
    doc.setFillColor(240, 249, 255);
    doc.roundedRect(14, yPos, 182, 30, 2, 2, 'F');
    doc.setDrawColor(125, 211, 252);
    doc.roundedRect(14, yPos, 182, 30, 2, 2, 'S');

    doc.setTextColor(3, 105, 161);
    doc.setFontSize(9.5);
    doc.setFont("helvetica", "bold");
    doc.text("AI VISUAL SUMMARY (WHAT IS ACTUALLY IN THE IMAGE)", 18, yPos + 7);

    doc.setTextColor(30, 41, 59);
    doc.setFontSize(8.5);
    doc.setFont("helvetica", "normal");
    const summaryText =
        item.summary ||
        item.errorDetail ||
        primary?.description ||
        "No defects or anomalies were recorded for this image.";
    const splitSummary = doc.splitTextToSize(String(summaryText), 174);
    doc.text(splitSummary, 18, yPos + 14);

    yPos += Math.max(36, splitSummary.length * 4 + 22);

    // 4. Notes / Recommended Action
    doc.setFillColor(240, 253, 244);
    doc.roundedRect(14, yPos, 182, 32, 2, 2, 'F');
    doc.setDrawColor(134, 239, 172);
    doc.roundedRect(14, yPos, 182, 32, 2, 2, 'S');

    doc.setTextColor(21, 128, 61);
    doc.setFontSize(9.5);
    doc.setFont("helvetica", "bold");
    doc.text("NOTES / RECOMMENDED ACTION", 18, yPos + 7);

    doc.setTextColor(30, 41, 59);
    doc.setFontSize(8.5);
    doc.setFont("helvetica", "normal");
    const solutionDetail =
        item.solutionDetail ||
        primary?.solutionEnglish ||
        "No corrective action required based on the recorded visual analysis.";
    const splitSolution = doc.splitTextToSize(String(solutionDetail), 174);
    doc.text(splitSolution, 18, yPos + 14);

    yPos += Math.max(38, splitSolution.length * 4 + 22);

    // 5. Detections / Observations Table
    if (detections.length > 0) {
        const tableColumn = ["Item / Finding", "Category", "Severity", "Confidence", "Description / Action"];
        const tableRows = detections.map((det) => [
            det.type || "Observation",
            det.category || "OBJECT",
            det.severity || "INFO",
            det.confidence != null ? `${det.confidence}%` : "N/A",
            [det.description, det.solutionEnglish].filter(Boolean).join(" — ") || "No notes."
        ]);

        autoTable(doc, {
            head: [tableColumn],
            body: tableRows,
            startY: yPos,
            theme: 'grid',
            headStyles: { fillColor: [15, 23, 42] },
            styles: { fontSize: 8, cellPadding: 2.5 },
            columnStyles: {
                0: { cellWidth: 32 },
                1: { cellWidth: 22 },
                2: { cellWidth: 20 },
                3: { cellWidth: 20 },
                4: { cellWidth: 'auto' }
            }
        });
    } else {
        doc.setTextColor(71, 85, 105);
        doc.setFontSize(9);
        doc.text("No defects or notable anomalies detected in this image.", 14, yPos + 6);
    }

    const pageCount = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFontSize(8);
        doc.setTextColor(140, 150, 160);
        doc.text(
            `Submersible Micro Robot AI Mission Control • Page ${i} of ${pageCount}`,
            105,
            288,
            { align: 'center' }
        );
    }

    const locationCategory = sanitizeFilePart(item.inspectionArea || item.environmentType, "Location");
    const missionInfo = sanitizeFilePart(item.missionName, "Mission");
    const findingInfo = sanitizeFilePart(primary?.type || item.defectType || item.sceneType, "Inspection");
    const dateFormatted = new Date(item.timestamp || Date.now()).toISOString().split("T")[0];

    doc.save(`${locationCategory}_Report_${missionInfo}_${findingInfo}_${dateFormatted}.pdf`);
};

/**
 * Generates a single multi-image batch inspection PDF containing every
 * captured/analyzed live-video frame, its factual summary, and all observations.
 */
export const generateBatchInspectionReport = async (items, options = {}) => {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) {
        throw new Error("No captured images available to export.");
    }

    const doc = new jsPDF();
    const missionName = options.missionName || list[0]?.missionName || "MANUAL";
    const inspectionArea = options.inspectionArea || list[0]?.inspectionArea || "Live Inspection";

    // Count conditions honestly
    const counts = { GOOD: 0, OBSERVATION: 0, "NEEDS ATTENTION": 0, CRITICAL: 0, UNANALYZED: 0 };
    list.forEach((it) => {
        const c = String(it.overallCondition || "").toUpperCase();
        if (c === "GOOD") counts.GOOD += 1;
        else if (c === "OBSERVATION") counts.OBSERVATION += 1;
        else if (c === "NEEDS ATTENTION") counts["NEEDS ATTENTION"] += 1;
        else if (c === "CRITICAL") counts.CRITICAL += 1;
        else counts.UNANALYZED += 1;
    });

    const timestamps = list
        .map((it) => new Date(it.timestamp || Date.now()).getTime())
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => a - b);
    const rangeStr = timestamps.length
        ? `${new Date(timestamps[0]).toLocaleString()}  ->  ${new Date(timestamps[timestamps.length - 1]).toLocaleString()}`
        : new Date().toLocaleString();

    // Cover / Summary Header
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, 210, 34, 'F');

    doc.setTextColor(34, 211, 238);
    doc.setFontSize(18);
    doc.setFont("helvetica", "bold");
    doc.text("SUBMERSIBLE MICRO ROBOT", 15, 14);

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(11);
    doc.setFont("helvetica", "normal");
    doc.text(`MULTI-FRAME AI VISUAL INSPECTION REPORT (${list.length} IMAGES)`, 15, 25);

    doc.setFontSize(8);
    doc.setTextColor(200, 200, 200);
    doc.text(`Generated: ${new Date().toLocaleString()}`, 195, 14, { align: 'right' });

    // Summary stats box
    doc.setFillColor(245, 247, 250);
    doc.roundedRect(14, 42, 182, 34, 3, 3, 'F');
    doc.setDrawColor(210, 215, 225);
    doc.roundedRect(14, 42, 182, 34, 3, 3, 'S');

    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9.5);
    doc.setFont("helvetica", "bold");
    doc.text(`Mission: ${missionName}   |   Area: ${inspectionArea}`, 18, 51);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(`Time Window: ${rangeStr}`, 18, 59);
    doc.text(
        `Total Frames: ${list.length}   |   Good: ${counts.GOOD}   |   Observation: ${counts.OBSERVATION}   |   Needs Attention: ${counts["NEEDS ATTENTION"]}   |   Critical: ${counts.CRITICAL}   |   Unanalyzed: ${counts.UNANALYZED}`,
        18,
        68
    );

    // Index table of all frames
    const indexRows = list.map((it, idx) => {
        const dets = Array.isArray(it.detections) ? it.detections : [];
        const summaryShort = it.summary
            ? String(it.summary).slice(0, 85)
            : (dets[0]?.type || (it.analysisError ? `Error: ${it.analysisError}` : "Not analyzed"));
        return [
            String(idx + 1),
            new Date(it.timestamp || Date.now()).toLocaleTimeString(),
            it.source || "Capture",
            it.sceneType || "—",
            it.overallCondition || "UNANALYZED",
            summaryShort
        ];
    });

    autoTable(doc, {
        head: [["#", "Time", "Source", "Scene", "Condition", "Summary / Finding"]],
        body: indexRows,
        startY: 82,
        theme: 'grid',
        headStyles: { fillColor: [15, 23, 42] },
        styles: { fontSize: 7.5, cellPadding: 2 },
        columnStyles: {
            0: { cellWidth: 8 },
            1: { cellWidth: 20 },
            2: { cellWidth: 22 },
            3: { cellWidth: 28 },
            4: { cellWidth: 24 },
            5: { cellWidth: 'auto' }
        }
    });

    // Detailed frame-by-frame pages (2 cards per page)
    let cardY = 20;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const slot = i % 2;
        if (slot === 0) {
            doc.addPage();
            cardY = 16;
        } else {
            cardY = 148;
        }

        const imageDataUrl = item.image ? await loadImageAsDataUrl(item.image) : null;
        const dets = Array.isArray(item.detections) ? item.detections : [];

        // Card container header
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, cardY, 182, 122, 2, 2, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, cardY, 182, 122, 2, 2, 'S');

        // Header bar
        doc.setFillColor(15, 23, 42);
        doc.rect(14, cardY, 182, 10, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(8.5);
        doc.setFont("helvetica", "bold");
        doc.text(
            `Frame #${i + 1}  •  ${new Date(item.timestamp || Date.now()).toLocaleString()}  •  ${item.source || "Capture"}`,
            18,
            cardY + 6.8
        );

        const [cr, cg, cb] = getConditionColor(item.overallCondition);
        doc.setTextColor(cr, cg, cb);
        doc.text(item.overallCondition || "UNANALYZED", 192, cardY + 6.8, { align: 'right' });

        // Image thumbnail
        if (imageDataUrl) {
            try {
                doc.addImage(imageDataUrl, 'JPEG', 18, cardY + 14, 62, 42);
            } catch {
                doc.setDrawColor(148, 163, 184);
                doc.rect(18, cardY + 14, 62, 42);
            }
        } else {
            doc.setDrawColor(148, 163, 184);
            doc.rect(18, cardY + 14, 62, 42);
            doc.setTextColor(100, 116, 139);
            doc.setFontSize(7.5);
            doc.text("Image unavailable", 49, cardY + 35, { align: 'center' });
        }

        // Right-side summary text
        doc.setTextColor(15, 23, 42);
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.text(`Scene: ${item.sceneType || "General Scene"}`, 84, cardY + 18);
        doc.text(`AI Confidence: ${item.accuracy != null ? `${item.accuracy}%` : "N/A"}`, 150, cardY + 18);

        doc.setFont("helvetica", "bold");
        doc.text("What AI Sees:", 84, cardY + 25);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(51, 65, 85);
        const frameSummary = item.summary
            ? String(item.summary)
            : (item.analysisError ? `Not analyzed: ${item.analysisError}` : "Not analyzed yet.");
        const wrappedSummary = doc.splitTextToSize(frameSummary, 108).slice(0, 6);
        doc.text(wrappedSummary, 84, cardY + 31);

        // Detections table inside the card
        if (dets.length > 0) {
            const detRows = dets.slice(0, 5).map((d) => [
                d.type || "Observation",
                d.category || "OBJECT",
                d.severity || "INFO",
                d.confidence != null ? `${d.confidence}%` : "—",
                [d.description, d.solutionEnglish].filter(Boolean).join(" — ").slice(0, 95) || "—"
            ]);
            autoTable(doc, {
                head: [["Label", "Category", "Severity", "Conf.", "Description / Note"]],
                body: detRows,
                startY: cardY + 60,
                margin: { left: 18, right: 18 },
                theme: 'grid',
                headStyles: { fillColor: [30, 41, 59], fontSize: 7 },
                styles: { fontSize: 6.8, cellPadding: 1.5 },
                columnStyles: {
                    0: { cellWidth: 28 },
                    1: { cellWidth: 19 },
                    2: { cellWidth: 16 },
                    3: { cellWidth: 13 },
                    4: { cellWidth: 'auto' }
                }
            });
        } else {
            doc.setTextColor(100, 116, 139);
            doc.setFontSize(8);
            doc.text(
                item.analysisError
                    ? `Analysis skipped/failed: ${String(item.analysisError).slice(0, 100)}`
                    : "No defects or notable anomalies detected in this frame.",
                18,
                cardY + 68
            );
        }
    }

    const totalPages = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);
        doc.setFontSize(8);
        doc.setTextColor(140, 150, 160);
        doc.text(
            `Submersible Micro Robot AI Mission Control • Batch Report (${list.length} frames) • Page ${p} of ${totalPages}`,
            105,
            289,
            { align: 'center' }
        );
    }

    const dateFormatted = new Date().toISOString().split("T")[0];
    doc.save(`${sanitizeFilePart(inspectionArea, "Inspection")}_Batch_Report_${sanitizeFilePart(missionName, "Mission")}_${list.length}_Frames_${dateFormatted}.pdf`);
};
