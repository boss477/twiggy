// The menu is in English letters, so a search in Hindi script is changed word by word before it is matched.
const SPELLINGS = `
aloo आलू | bhaji भाजी | bhature भटूरे भटूरा | bhel भेल | biryani बिरयानी बिरियानी | bowl बाउल | brownie ब्राउनी | butter बटर मक्खन
chaat चाट | chettinad चेट्टीनाड चेट्टिनाड | chicken चिकन मुर्गा मुर्गी | chikki चिक्की | chilli चिली मिर्च | chocolate चॉकलेट चाकलेट | chole छोले | coastal कोस्टल
combo कॉम्बो | crab क्रैब केकड़ा | curry करी | custard कस्टर्ड | dabeli दाबेली | dal दाल | dosa डोसा डोसे दोसा | dum दम | egg एग अंडा अंडे | fish फिश मछली
fried फ्राइड | fruit फ्रूट फल | fry फ्राई | grilled ग्रिल्ड | gulab गुलाब | hakka हक्का | hyderabadi हैदराबादी | idli इडली | jamun जामुन | jeera जीरा | josh जोश
kadai कड़ाई कड़ाही | kathi काठी | khichdi खिचड़ी | kung कुंग | large लार्ज बड़ा | lemon लेमन नींबू | makhani मखनी | manchurian मंचूरियन | masala मसाला
medu मेदु मेदू | millet मिलेट बाजरा | mutton मटन | mysore मैसूर | noodles नूडल्स नूडल | paneer पनीर | pani पानी | pao पाओ | paratha पराठा पराठे परांठा | pav पाव
peanut पीनट मूंगफली | prawn प्रॉन झींगा | puri पूरी पुरी | quinoa क्विनोआ | rasmalai रसमलाई | rava रवा | regular रेगुलर | rice राइस चावल | rogan रोगन | roll रोल
salad सलाद | sambar सांभर साम्भर | schezwan शेज़वान सेज़वान | special स्पेशल | sprouts स्प्राउट्स अंकुरित | thali थाली | tikka टिक्का | upma उपमा | vada वड़ा वडा
veg वेज शाकाहारी | vegan वीगन | chinese चाइनीज़ | dessert मिठाई मीठा डेज़र्ट | south दक्षिण साउथ | north उत्तर नॉर्थ | indian भारतीय इंडियन
breakfast नाश्ता नाश्ते | lunch लंच | dinner डिनर | spicy तीखा मसालेदार | cheap सस्ता | food खाना कुछ | good अच्छा`;

/** The same word can be typed in several ways: accents, the dot in ड़ and invisible joiners are dropped, and ँ becomes ं. */
const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f\u093c\u200c\u200d]/g, "").replaceAll("ँ", "ं");

export const HINDI_WORDS = new Map(SPELLINGS.trim().split(/[|\n]/).flatMap((group) => {
  const [english, ...hindi] = group.trim().split(" ");
  return hindi.map((word) => [fold(word), english] as const);
}));

/** Words we don't know stay as they are. They match no dish, so the search says so instead of showing everything. */
export const toEnglish = (text: string) => fold(text).replace(/[\u0900-\u0963]+/g, (word) => HINDI_WORDS.get(word) ?? word);
