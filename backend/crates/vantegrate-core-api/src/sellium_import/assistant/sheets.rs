//! Which sheet of a book a proposal takes (sellium-any-excel S3). The person chooses when more
//! than one can be it, and is asked before any card when a sheet looks like something else.
//! Nothing of a cell is told: names of sheets (fenced), counts and labels of the system.

use super::super::columns::TargetKind;
use super::super::default_sheet;
use super::super::plan::{self, CATEGORY};
use super::super::read::Sheet;
use super::{Bringable, columns_named, title_text};
use crate::sellium_import::columns;
use crate::vantios_prompt::wrap_untrusted;

/// What one kind of record reads in the titles of a sheet.
struct Reading {
    /// The field of each column.
    fields: Vec<Option<String>>,
    /// How many of them tell this kind from another.
    known: usize,
}

impl Reading {
    fn name(&self) -> Option<usize> {
        self.fields
            .iter()
            .position(|f| f.as_deref() == Some("Name"))
    }
}

/// Titles that name something of every kind, and so say nothing of which one a sheet is.
const OF_ANY_KIND: [&str; 2] = ["descripcion", "detalle"];

/// Whether a sheet fits the kind asked: it does not when the other kind recognises more fields
/// in it and the asked one has no column for its name, or both take the name from the same one.
fn fits(asked: &Reading, other: &Reading) -> bool {
    let own = asked.name();
    other.known <= asked.known || (own.is_some() && own != other.name())
}

/// Whether the kind asked fits a sheet with what another kind reads in it. Categories have rules
/// of their own: a sheet looks like a list of them only with a column for their name and one for
/// their order, and the column of each product's category is not their name.
fn fits_beside(asked: &Bringable, own: &Reading, other_kind: &Bringable, other: &Reading) -> bool {
    let is_category = |kind: &Bringable| kind.context.object.api_name == CATEGORY;
    let has = |key: &str| other.fields.iter().any(|f| f.as_deref() == Some(key));
    if is_category(other_kind) && !(has("Name") && has("displayOrder")) {
        return true;
    }
    let refers = |at: usize| {
        let field = other.fields.get(at).and_then(Option::as_deref);
        field
            .and_then(|key| other_kind.context.target(key))
            .is_some_and(|t| t.kind == TargetKind::Category)
    };
    if is_category(asked) && own.name().is_some_and(refers) {
        return other.known <= own.known;
    }
    fits(own, other)
}

/// Whether a sheet is told as one of this kind too: it has its name and looks like no other.
pub(super) fn listed(kinds: &[Bringable], kind: &Bringable, sheet: &Sheet) -> bool {
    found(kind, sheet).name().is_some() && looks_like(kinds, kind, sheet).is_none()
}

/// The field of each column, under the row this kind takes for the titles.
fn found(kind: &Bringable, sheet: &Sheet) -> Reading {
    let object = kind.context.object.api_name.as_str();
    let header = plan::detect_header(object, sheet, &kind.context.targets);
    let titles = plan::titles(sheet, header);
    let fields = columns::recognise(object, &titles, &kind.context.targets);
    let known = titles
        .iter()
        .zip(&fields)
        .filter(|(title, field)| {
            field.is_some() && !OF_ANY_KIND.contains(&columns::normalize(title).as_str())
        })
        .count();
    Reading { fields, known }
}

/// The rows under the titles; a sheet too large to be taken holds none.
fn rows(kind: &Bringable, sheet: &Sheet) -> usize {
    let object = kind.context.object.api_name.as_str();
    let header = plan::detect_header(object, sheet, &kind.context.targets);
    plan::data_rows(sheet, header).count()
}

/// What a sheet that does not fit looks like, by the labels of the system.
fn looks_like(kinds: &[Bringable], asked: &Bringable, sheet: &Sheet) -> Option<String> {
    let own = found(asked, sheet);
    kinds
        .iter()
        .filter(|kind| kind.context.object.api_name != asked.context.object.api_name)
        .map(|kind| (kind, found(kind, sheet)))
        .filter(|(kind, other)| !fits_beside(asked, &own, kind, other))
        // Of two that know as many of its columns, categories are not the one said.
        .max_by_key(|(kind, other)| {
            (other.known, kind.context.object.api_name != CATEGORY)
        })
        .map(|(kind, other)| {
            let labels: Vec<&str> = other
                .fields
                .iter()
                .flatten()
                .filter_map(|field| kind.context.target(field))
                .map(|target| target.label.as_str())
                .collect();
            format!("parece de {} (campos {})", kind.words, labels.join(", "))
        })
}

/// Names of sheets are text of the file: clipped, without invisible characters and fenced.
fn fenced(lines: &[String], delimiter: &str) -> String {
    wrap_untrusted(delimiter, "hojas del archivo", &lines.join("\n"))
}

fn quoted(sheet: &Sheet) -> String {
    format!("«{}»", title_text(&sheet.name))
}

/// The sheet of this name: as written first, then compared normalised.
pub(super) fn named(sheets: &[Sheet], asked: &str, delimiter: &str) -> Result<usize, String> {
    let shown: Vec<(u32, String)> = (0..).zip(sheets.iter().map(|s| s.name.clone())).collect();
    let why = match columns_named(&shown, asked)[..] {
        [index] => return Ok(index as usize),
        [] => "La hoja pedida no está en el archivo.",
        _ => "Hay más de una hoja que puede ser la pedida.",
    };
    let names: Vec<String> = sheets.iter().map(quoted).collect();
    Err(format!(
        "{why} Las hojas son:\n{}\nPreguntale a la persona cuál y mandá en `sheet` su nombre tal \
         como está acá. No elijas vos.",
        fenced(&names, delimiter)
    ))
}

/// The person has to choose among these sheets.
fn which(
    asked: &Bringable,
    kinds: &[Bringable],
    sheets: &[Sheet],
    among: &[usize],
    delimiter: &str,
) -> String {
    let lines: Vec<String> = among
        .iter()
        .map(|i| {
            let sheet = &sheets[*i];
            let mut line = match rows(asked, sheet) {
                1 => format!("{}: 1 fila", quoted(sheet)),
                n => format!("{}: {n} filas", quoted(sheet)),
            };
            if let Some(looks) = looks_like(kinds, asked, sheet) {
                line.push_str(&format!(", {looks}"));
            }
            line
        })
        .collect();
    format!(
        "El archivo tiene más de una hoja para elegir:\n{}\nPreguntale a la persona cuál traer \
         como {} y volvé a llamar con `sheet`. No elijas vos.",
        fenced(&lines, delimiter),
        asked.words
    )
}

/// The sheet a new review takes, or what has to be asked before there is one.
pub(super) fn choose(
    kinds: &[Bringable],
    object: &str,
    sheets: &[Sheet],
    (asked_name, even_so): (Option<&str>, bool),
    delimiter: &str,
) -> Result<usize, String> {
    let by_name = asked_name
        .map(|name| named(sheets, name, delimiter))
        .transpose()?;
    let Some(asked) = kinds.iter().find(|k| k.context.object.api_name == object) else {
        return Ok(by_name.unwrap_or_else(|| default_sheet(sheets)));
    };
    let mut with_rows: Vec<usize> = (0..sheets.len())
        .filter(|i| rows(asked, &sheets[*i]) > 0)
        .collect();
    // Notes or instructions do not compete with a sheet that has columns of some kind, nor hide
    // that it is of another one.
    let known = |i: &usize| {
        let sheet = &sheets[*i];
        found(asked, sheet).fields.iter().any(Option::is_some) || looks_like(kinds, asked, sheet).is_some()
    };
    if by_name.is_none() && with_rows.iter().any(known) {
        with_rows.retain(known);
    }
    let index = match by_name {
        Some(index) => index,
        None => {
            let fitting: Vec<usize> = with_rows
                .iter()
                .copied()
                .filter(|i| looks_like(kinds, asked, &sheets[*i]).is_none())
                .collect();
            match fitting[..] {
                [only] => return Ok(only),
                [] if with_rows.len() > 1 => {
                    return Err(match even_so {
                        true => which(asked, kinds, sheets, &with_rows, delimiter),
                        false => format!(
                            "Ninguna hoja parece de {}. {} Si confirma que igual lo es, mandá \
                             además `even_so: true`.",
                            asked.words,
                            which(asked, kinds, sheets, &with_rows, delimiter)
                        ),
                    });
                }
                [] => with_rows
                    .first()
                    .copied()
                    .unwrap_or_else(|| default_sheet(sheets)),
                _ => return Err(which(asked, kinds, sheets, &fitting, delimiter)),
            }
        }
    };
    let mismatch = (!even_so && with_rows.contains(&index))
        .then(|| looks_like(kinds, asked, &sheets[index]))
        .flatten();
    let Some(looks) = mismatch else {
        return Ok(index);
    };
    let sheet = match sheets.len() {
        1 => String::new(),
        _ => format!(
            "La hoja es:\n{}\n",
            fenced(&[quoted(&sheets[index])], delimiter)
        ),
    };
    Err(format!(
        "{sheet}La hoja no parece de {words}: por sus títulos {looks}. Preguntale a la persona \
         qué es antes de seguir; solo si confirma que son {words}, volvé a llamar con \
         `even_so: true`{again}.",
        words = asked.words,
        again = match sheets.len() {
            1 => "",
            _ => " y el nombre de esa hoja en `sheet`",
        }
    ))
}

#[cfg(test)]
mod tests {
    use super::{Reading, fits};

    fn found(names: &[&str]) -> Reading {
        let fields: Vec<_> = names
            .iter()
            .map(|f| (!f.is_empty()).then(|| (*f).to_string()))
            .collect();
        let known = fields.iter().flatten().count();
        Reading { fields, known }
    }

    #[test]
    fn a_sheet_does_not_fit_when_the_other_kind_knows_more_of_it_and_the_name_is_not_its_own() {
        // Products asked of a sheet of customers, both reading the name from the first column.
        assert!(!fits(
            &found(&["Name", "", ""]),
            &found(&["Name", "identificacion", "email"])
        ));
        // And customers of a sheet of products.
        assert!(!fits(
            &found(&["Name", "", ""]),
            &found(&["Name", "sku", "priceCents"])
        ));
        // No column for the name of the asked kind.
        assert!(!fits(&found(&["", ""]), &found(&["Name", "email"])));
    }

    #[test]
    fn a_sheet_fits_with_a_name_of_its_own_as_many_fields_or_nothing_recognised() {
        // A column for the customer and another for the product.
        let products = found(&["", "Name", ""]);
        let customers = found(&["Name", "", "email"]);
        assert!(fits(&products, &customers));
        assert!(fits(&customers, &products));
        // The other kind knows as many, or fewer.
        assert!(fits(&found(&["Name"]), &found(&["Name"])));
        assert!(fits(&found(&["Name", "sku"]), &found(&["Name", ""])));
        // Nothing recognised is not a mismatch.
        assert!(fits(&found(&["", ""]), &found(&["", ""])));
    }
}
