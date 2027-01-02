//! Parse declarations, restricted nested selectors, local URLs, and conditionals.
//! CSS remains data. The renderer is still responsible for layout and painting.
use super::*;
use cssparser::{ParseError, Parser, Token};
type CssResult<'i> = Result<(), ParseError<()>>;

fn local(path: &str) -> bool {
    let Ok(v) = archive::decode(path.trim()) else {
        return false;
    };
    re!(r"^/(uploads|assets)/[A-Za-z0-9_./% #@()-]+$").is_match(&v)
        && !v.contains("..")
        && !v.contains("//")
}
fn selector(tokens: &[Token<'_>]) -> bool {
    if matches!(tokens.first(),Some(Token::AtKeyword(key))if matches!(key.to_ascii_lowercase().as_str(),"media"|"supports"))
    {
        return tokens.len() > 1;
    }
    if tokens.is_empty() || tokens.iter().filter(|t| matches!(t, Token::Comma)).count() >= 16 {
        return false;
    }
    for segment in tokens.split(|t| matches!(t, Token::Comma)) {
        let mut scoped = false;
        let mut first = true;
        let mut prev_space = false;
        for tok in segment {
            if matches!(tok, Token::WhiteSpace(_)) {
                prev_space = true;
                continue;
            }
            if first {
                scoped = !matches!(tok, Token::Delim('&' | '+' | '~' | '|' | '>'));
            }
            match tok {
                Token::Ident(name)
                    if matches!(
                        name.to_ascii_lowercase().as_str(),
                        "html" | "body" | "root" | "host" | "host-context" | "global" | "scope"
                    ) =>
                {
                    return false
                }
                Token::Delim('&') if !first => return false,
                Token::Delim('+' | '~' | '|') if !scoped => return false,
                Token::Delim('>') => scoped = true,
                Token::AtKeyword(_) => return false,
                _ if prev_space && !first => scoped = true,
                _ => {}
            }
            first = false;
            prev_space = false;
        }
        if first {
            return false;
        }
    }
    true
}
fn declaration(tokens: &[Token<'_>]) -> bool {
    let mut nonempty = tokens.iter().filter(|t| !matches!(t, Token::WhiteSpace(_)));
    let Some(Token::Ident(name)) = nonempty.next() else {
        return tokens.iter().all(|x| matches!(x, Token::WhiteSpace(_)));
    };
    if !matches!(nonempty.next(), Some(Token::Colon)) {
        return false;
    }
    let Some(value) = nonempty.next() else {
        return false;
    };
    match name.to_ascii_lowercase().as_str() {
        "behavior" | "-moz-binding" | "binding" => false,
        "font-size" => match value {
            Token::Ident(k) => matches!(
                k.to_ascii_lowercase().as_str(),
                "inherit"
                    | "initial"
                    | "unset"
                    | "revert"
                    | "revert-layer"
                    | "xx-small"
                    | "x-small"
                    | "small"
                    | "medium"
                    | "large"
                    | "x-large"
                    | "xx-large"
                    | "xxx-large"
                    | "larger"
                    | "smaller"
                    | "math"
            ),
            Token::Dimension { .. } | Token::Percentage { .. } | Token::Function(_) => true,
            Token::Number { value, .. } => *value == 0.,
            _ => false,
        },
        _ => true,
    }
}
#[derive(Default)]
struct Limits {
    nodes: usize,
    rules: usize,
}
fn parse<'i>(
    parser: &mut Parser<'i>,
    level: u8,
    block: bool,
    scope: usize,
    budget: &mut Limits,
) -> CssResult<'i> {
    if level > 12 || scope > 128 {
        return Err(ParseError::custom(()));
    }
    let mut tokens = vec![];
    while let Ok(token) = parser.next_including_whitespace().cloned() {
        budget.nodes += 1;
        if token.is_parse_error() || budget.nodes > 6000 || budget.rules > 400 {
            return Err(ParseError::custom(()));
        }
        if tokens.is_empty() && matches!(token, Token::WhiteSpace(_)) {
            continue;
        }
        match &token {
            Token::CurlyBracketBlock => {
                if !block || !selector(&tokens) {
                    return Err(ParseError::custom(()));
                }
                let width = tokens.iter().filter(|t| matches!(t, Token::Comma)).count() + 1;
                budget.rules += 1;
                parser.parse_nested_block(|p| parse(p, level + 1, true, scope * width, budget))?;
                tokens.clear();
                continue;
            }
            Token::Semicolon => {
                if !block || !declaration(&tokens) {
                    return Err(ParseError::custom(()));
                }
                tokens.clear();
                budget.rules += 1;
                continue;
            }
            Token::UnquotedUrl(url) if !local(url) => return Err(ParseError::custom(())),
            Token::QuotedString(value)
                if re!(r"(?i)^(?:[a-z][\w+.-]*:|//)").is_match(value.trim()) =>
            {
                return Err(ParseError::custom(()))
            }
            Token::Function(kind) => {
                let kind = kind.to_ascii_lowercase();
                if matches!(
                    kind.as_str(),
                    "paint"
                        | "expression"
                        | "image-set"
                        | "-webkit-image-set"
                        | "host"
                        | "host-context"
                        | "global"
                        | "scope"
                ) {
                    return Err(ParseError::custom(()));
                }
                parser.parse_nested_block(|p| {
                    if kind == "url" {
                        if !local(p.expect_string()?) {
                            return Err(ParseError::custom(()));
                        }
                        return Ok(());
                    }
                    if kind == "var" && !p.expect_ident()?.starts_with("--") {
                        return Err(ParseError::custom(()));
                    }
                    parse(p, level + 1, false, scope, budget)
                })?;
            }
            Token::ParenthesisBlock | Token::SquareBracketBlock => {
                parser.parse_nested_block(|p| parse(p, level + 1, false, scope, budget))?
            }
            Token::Delim('?') | Token::CDO | Token::CDC => return Err(ParseError::custom(())),
            Token::Delim('&') if !block => return Err(ParseError::custom(())),
            _ => {}
        }
        tokens.push(token);
    }
    if block && !declaration(&tokens) || budget.rules > 400 {
        return Err(ParseError::custom(()));
    }
    Ok(())
}
pub fn css(v: &V) -> bool {
    let Some(x) = v.as_str() else { return false };
    if x.len() > 20480 || x.contains('\0') || re!(r"(?i)</?script\b").is_match(x) {
        return false;
    }
    // The CSS tokenizer implicitly closes open blocks at EOF. Incomplete drafts
    // must be rejected instead of being silently made permanent.
    let mut quote = None;
    let mut escaped = false;
    let mut stack = vec![];
    let mut chars = x.chars().peekable();
    while let Some(c) = chars.next() {
        if escaped {
            escaped = false;
            continue;
        }
        if c == '\\' {
            escaped = true;
            continue;
        }
        if let Some(q) = quote {
            if c == q {
                quote = None
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            '/' if chars.peek() == Some(&'*') => {
                chars.next();
                let mut ended = false;
                while let Some(c) = chars.next() {
                    if c == '*' && chars.peek() == Some(&'/') {
                        chars.next();
                        ended = true;
                        break;
                    }
                }
                if !ended {
                    return false;
                }
            }
            '{' => stack.push('}'),
            '[' => stack.push(']'),
            '(' => stack.push(')'),
            '}' | ']' | ')' if stack.pop() != Some(c) => return false,
            _ => {}
        }
        if stack.len() > 12 {
            return false;
        }
    }
    if !stack.is_empty() || quote.is_some() || escaped {
        return false;
    }

    parse(&mut Parser::new(x), 0, true, 1, &mut Limits::default()).is_ok()
}
