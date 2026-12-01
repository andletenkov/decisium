@url:http://127.0.0.1:4791/tabs.html
Feature: A popup that closes itself hands back to its opener

  Scenario: Sign in through a popup
    When I click "Sign in with a popup"
    And I enter "ada" as the user name
    And I click "Authorize"
    Then I should see "Signed in as ada"
    When I click the "Open without opener" link
    Then I should see "Manul Plush"
